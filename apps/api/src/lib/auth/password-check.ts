// Is this password acceptable? (spec 31, PLT-002.) Run when a password is SET — accepting an invite, resetting,
// changing — and never at sign-in, so an existing password that later turns up in a breach does not lock anyone out.
//
// Three checks, cheapest first: length and the person's own details (shared with the form, `@hrms/shared`), then
// whether the password has appeared in a known breach. The breach check sits behind `BreachedPasswordChecker` so the
// network is one small class, a fake in tests, and a one-line switch (`PASSWORD_BREACH_CHECK=off`).
import { createHash } from "node:crypto";
import {
  BREACHED_PASSWORD_MESSAGE,
  newPasswordSchemaFor,
  passwordPolicyIssue,
  passwordRequestSchemas,
  type PasswordContext,
  type PasswordPolicyMode,
} from "@hrms/shared";
import { env } from "../env.js";
import { AppError } from "../errors.js";

/**
 * The policy this process enforces for a NEW password. `relaxed` only with AUTH_RELAXED_PASSWORD_POLICY=true, which the
 * env schema already refuses in production and against a non-local database; the NODE_ENV test here is a second lock.
 */
export const passwordPolicyMode: PasswordPolicyMode =
  env.AUTH_RELAXED_PASSWORD_POLICY && env.NODE_ENV !== "production" ? "relaxed" : "strict";

/** The reset / accept-invite / change-password bodies for that policy — what the auth routes parse with. */
export const passwordRequests = passwordRequestSchemas(passwordPolicyMode);

export interface BreachedPasswordChecker {
  /** True if the password is known to be breached. Throws if the answer cannot be had. */
  isBreached(password: string): Promise<boolean>;
}

const HIBP_RANGE_URL = "https://api.pwnedpasswords.com/range/";
const HIBP_TIMEOUT_MS = 3000;

/**
 * Have I Been Pwned's range API (k-anonymity): the SHA-1 of the password is split, only its first five hex characters
 * are sent, and the rest is matched here against every suffix that shares that prefix. The password itself, and its
 * full hash, never leave the server. `Add-Padding` makes every response a similar size, so its length reveals nothing.
 */
export class HibpBreachedPasswordChecker implements BreachedPasswordChecker {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async isBreached(password: string): Promise<boolean> {
    const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);

    const response = await this.fetchImpl(`${HIBP_RANGE_URL}${prefix}`, {
      headers: { "Add-Padding": "true", "User-Agent": "hrms-password-check" },
      signal: AbortSignal.timeout(HIBP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Breached-password service answered ${response.status}`);

    const body = await response.text();
    return body.split("\n").some((line) => {
      const [lineSuffix, count] = line.trim().split(":");
      // A padded entry has a count of 0 and is not a real hit.
      return lineSuffix === suffix && Number(count) > 0;
    });
  }
}

class NoBreachedPasswordChecker implements BreachedPasswordChecker {
  async isBreached(): Promise<boolean> {
    return false;
  }
}

let checker: BreachedPasswordChecker | null = null;

export const getBreachedPasswordChecker = (): BreachedPasswordChecker => {
  checker ??= env.PASSWORD_BREACH_CHECK === "hibp" ? new HibpBreachedPasswordChecker() : new NoBreachedPasswordChecker();
  return checker;
};

/** Tests swap the checker; passing null restores the configured one. */
export const setBreachedPasswordChecker = (replacement: BreachedPasswordChecker | null): void => {
  checker = replacement;
};

type Warn = (line: string) => void;

const validation = (message: string, field: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

/**
 * Throws a field-level VALIDATION_ERROR (on `field`) unless the password may be used. If the breach service cannot be
 * reached it follows `PASSWORD_BREACH_CHECK_FAILURE`: `open` accepts and logs a warning (never the password or its
 * hash), `closed` refuses.
 */
export const assertPasswordAllowed = async (
  password: string,
  context: PasswordContext,
  field = "password",
  options: { checker?: BreachedPasswordChecker; warn?: Warn; onUnavailable?: "open" | "closed"; mode?: PasswordPolicyMode } = {},
): Promise<void> => {
  const mode = options.mode ?? passwordPolicyMode;
  const length = newPasswordSchemaFor(mode).safeParse(password);
  if (!length.success) throw validation(length.error.issues[0]?.message ?? "Choose a stronger password", field);
  // Relaxed (local development only): length is the whole rule. Nearly every short password is in a breach list,
  // so the breach check would make the mode useless; the name/common checks go with it.
  if (mode === "relaxed") return;

  const issue = passwordPolicyIssue(password, context);
  if (issue) throw validation(issue, field);

  const warn = options.warn ?? ((line: string) => console.warn(line));
  try {
    if (await (options.checker ?? getBreachedPasswordChecker()).isBreached(password)) {
      throw validation(BREACHED_PASSWORD_MESSAGE, field);
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    if ((options.onUnavailable ?? env.PASSWORD_BREACH_CHECK_FAILURE) === "closed") {
      throw validation("We could not check this password against known breaches right now. Try again in a few minutes", field);
    }
    warn(`[auth] breached-password check unavailable, accepting the password: ${err instanceof Error ? err.message : String(err)}`);
  }
};
