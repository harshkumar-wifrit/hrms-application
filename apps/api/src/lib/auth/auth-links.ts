// The one-time link in a password-reset or invite email (spec 31, PLT-008).
//
// The problem it solves: a notification is stored (its `data`, its rendered body, its delivery row, its job), and a
// link that signs someone in must not be in any of them. So the token is never stored and never passed around. It is
// derived — `HMAC(server secret, token row id)` — only at the moment the email is built, and the database keeps just
// its SHA-256. A copy of the database therefore holds nothing that can be used as a link, and the notice carries only
// the row's id (`linkId`), which is useless without the secret.
//
// A link is single use (`usedAt`), expires, and issuing a new one for the same person and purpose ends the older ones.
import { createHash, createHmac, randomUUID } from "node:crypto";
import type { Prisma } from "../../generated/prisma/client.js";

export type AuthLinkPurpose = "reset" | "invite";

const LINK_PATH: Record<AuthLinkPurpose, string> = { reset: "/reset-password", invite: "/accept-invite" };

// The configuration is read when a link is made or opened, not when this file loads: modules that only need the pure
// helpers below (and the unit tests that import them) then do not need a fully configured environment.
const loadEnv = async () => (await import("../env.js")).env;

/** The token for a link row. Deterministic, so the email job can rebuild it; unguessable without the secret. */
export const linkTokenFor = async (linkId: string): Promise<string> =>
  createHmac("sha256", (await loadEnv()).JWT_REFRESH_SECRET).update(`auth-link:v1:${linkId}`).digest("hex");

export const hashLinkToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** The URL a person opens, built only when the email is composed. */
export const linkUrlFor = async (purpose: AuthLinkPurpose, linkId: string): Promise<string> => {
  const { portalOrigin } = await import("../notify/email-provider.js");
  return `${portalOrigin()}${LINK_PATH[purpose]}?token=${await linkTokenFor(linkId)}`;
};

type LinkDb = Pick<Prisma.TransactionClient, "passwordResetToken">;

/**
 * Creates the link row and ends every earlier, still-open link of the same purpose for this user (they are expired
 * now rather than marked used, so `usedAt` keeps meaning "this link was spent"). Returns the row's id — the only
 * thing the email job needs.
 */
export const issueAuthLink = async (
  db: LinkDb,
  params: { userId: string; purpose: AuthLinkPurpose; ttlMinutes: number; now?: Date },
): Promise<{ id: string; expiresAt: Date }> => {
  const now = params.now ?? new Date();
  await db.passwordResetToken.updateMany({
    where: { userId: params.userId, purpose: params.purpose, usedAt: null, expiresAt: { gt: now } },
    data: { expiresAt: now },
  });

  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + params.ttlMinutes * 60_000);
  await db.passwordResetToken.create({
    data: { id, userId: params.userId, purpose: params.purpose, tokenHash: hashLinkToken(await linkTokenFor(id)), expiresAt },
  });
  return { id, expiresAt };
};

/** "1 hour", "7 days" — how the email says how long the link lasts. */
export const describeLinkLifetime = (ttlMinutes: number): string => {
  if (ttlMinutes % (24 * 60) === 0) {
    const days = ttlMinutes / (24 * 60);
    return days === 1 ? "1 day" : `${days} days`;
  }
  if (ttlMinutes % 60 === 0) {
    const hours = ttlMinutes / 60;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  return `${ttlMinutes} minutes`;
};
