import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import { assertPasswordAllowed, HibpBreachedPasswordChecker, type BreachedPasswordChecker } from "./password-check.js";

const sha1 = (value: string): string => createHash("sha1").update(value).digest("hex").toUpperCase();

const never: BreachedPasswordChecker = { isBreached: async () => false };
const always: BreachedPasswordChecker = { isBreached: async () => true };
const down: BreachedPasswordChecker = {
  isBreached: async () => {
    throw new Error("connect ETIMEDOUT");
  },
};

describe("HibpBreachedPasswordChecker (k-anonymity)", () => {
  const password = "correct horse battery staple";
  const hash = sha1(password);

  it("sends only the first five characters of the SHA-1, never the password or the rest of the hash", async () => {
    const fetchImpl = vi.fn(async () => new Response(`${"0".repeat(35)}:0\r\n`, { status: 200 }));

    await new HibpBreachedPasswordChecker(fetchImpl as unknown as typeof fetch).isBreached(password);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(url).not.toContain(hash.slice(5));
    expect(url).not.toContain(encodeURIComponent(password));
    expect((init.headers as Record<string, string>)["Add-Padding"]).toBe("true");
  });

  it("is breached when the rest of the hash is in the response with a count", async () => {
    const body = `0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n${hash.slice(5)}:42\r\n`;
    const checker = new HibpBreachedPasswordChecker((async () => new Response(body)) as unknown as typeof fetch);
    expect(await checker.isBreached(password)).toBe(true);
  });

  it("is not breached when the suffix is absent, or present only as padding (count 0)", async () => {
    const absent = new HibpBreachedPasswordChecker((async () => new Response("0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n")) as unknown as typeof fetch);
    expect(await absent.isBreached(password)).toBe(false);
    const padded = new HibpBreachedPasswordChecker((async () => new Response(`${hash.slice(5)}:0\r\n`)) as unknown as typeof fetch);
    expect(await padded.isBreached(password)).toBe(false);
  });

  it("throws, rather than answering 'not breached', when the service errors", async () => {
    const checker = new HibpBreachedPasswordChecker((async () => new Response("nope", { status: 503 })) as unknown as typeof fetch);
    await expect(checker.isBreached(password)).rejects.toThrow(/503/);
  });
});

describe("PLT-002 assertPasswordAllowed", () => {
  const context = { email: "priya@acme.in", name: "Priya Sharma" };

  it("rejects 11 characters and accepts 12, as a field error on the field it was given", async () => {
    await expect(assertPasswordAllowed("a1b2c3d4e5f", context, "newPassword", { checker: never })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      field: "newPassword",
      message: "Use at least 12 characters",
    });
    await expect(assertPasswordAllowed("a1b2c3d4e5f6", context, "newPassword", { checker: never })).resolves.toBeUndefined();
  });

  it("rejects a breached password with the reason", async () => {
    await expect(assertPasswordAllowed("a1b2c3d4e5f6", context, "password", { checker: always })).rejects.toMatchObject({
      status: 400,
      field: "password",
      message: expect.stringMatching(/data breach/),
    });
  });

  it("does not ask the breach service about a password that already fails the cheap checks", async () => {
    const checker = { isBreached: vi.fn(async () => false) };
    await expect(assertPasswordAllowed("short", context, "password", { checker })).rejects.toBeTruthy();
    await expect(assertPasswordAllowed("priya@acme.in", { email: "priya@acme.in" }, "password", { checker })).rejects.toBeTruthy();
    expect(checker.isBreached).not.toHaveBeenCalled();
  });

  it("with the service down it fails OPEN by default: accepts the password and logs a warning that names no password or hash", async () => {
    const warn = vi.fn();
    await expect(assertPasswordAllowed("a1b2c3d4e5f6", context, "password", { checker: down, warn })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/unavailable/);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("a1b2c3d4e5f6");
    expect(String(warn.mock.calls[0]?.[0])).not.toContain(sha1("a1b2c3d4e5f6"));
  });

  it("with the service down and PASSWORD_BREACH_CHECK_FAILURE=closed it refuses, asking to try again", async () => {
    const warn = vi.fn();
    await expect(assertPasswordAllowed("a1b2c3d4e5f6", context, "password", { checker: down, warn, onUnavailable: "closed" })).rejects.toMatchObject({
      status: 400,
      field: "password",
      message: expect.stringMatching(/try again/i),
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("relaxed development password policy (AUTH_RELAXED_PASSWORD_POLICY)", () => {
  const context = { email: "test@acme.in", name: "Test User" };

  it("is strict by default (the flag is off unless set)", async () => {
    const { passwordPolicyMode } = await import("./password-check.js");
    expect(passwordPolicyMode).toBe("strict");
    await expect(assertPasswordAllowed("test", context, "password", { checker: never })).rejects.toMatchObject({ field: "password" });
  });

  it("accepts a four-character password with no composition, name, common or breach checks", async () => {
    for (const password of ["test", "1234", "aaaa", "abcd"]) {
      await expect(assertPasswordAllowed(password, context, "password", { checker: always, mode: "relaxed" })).resolves.toBeUndefined();
    }
  });

  it("still refuses fewer than four characters, and more than 72 bytes", async () => {
    for (const password of ["", "a", "ab", "abc"]) {
      await expect(assertPasswordAllowed(password, context, "password", { checker: never, mode: "relaxed" })).rejects.toMatchObject({
        status: 400,
        message: "Use at least 4 characters",
        field: "password",
      });
    }
    await expect(assertPasswordAllowed("a".repeat(73), context, "password", { checker: never, mode: "relaxed" })).rejects.toBeTruthy();
  });

  it("keeps every strict rule in strict mode", async () => {
    await expect(assertPasswordAllowed("abcdefghijk", context, "password", { checker: never, mode: "strict" })).rejects.toMatchObject({
      message: "Use at least 12 characters",
    });
    await expect(assertPasswordAllowed("a1b2c3d4e5f6", context, "password", { checker: always, mode: "strict" })).rejects.toBeTruthy();
    await expect(assertPasswordAllowed("a1b2c3d4e5f6", context, "password", { checker: never, mode: "strict" })).resolves.toBeUndefined();
  });
});
