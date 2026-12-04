// The TOTP secret at rest (spec 32 / 27): encrypted, readable only for the tenant it was written for, never plaintext.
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

import { openTotpSecret, sealTotpSecret } from "./secret-store.js";

const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("sealing a TOTP secret", () => {
  it("does not contain the secret, and opens back to it", () => {
    const sealed = sealTotpSecret(SECRET, "tenant-a");
    expect(JSON.stringify(sealed)).not.toContain(SECRET);
    expect(sealed).toEqual({ v: expect.any(Number), iv: expect.any(String), ct: expect.any(String), tag: expect.any(String) });
    expect(openTotpSecret(sealed, "tenant-a")).toBe(SECRET);
  });

  it("is different every time", () => {
    expect(sealTotpSecret(SECRET, "tenant-a")).not.toEqual(sealTotpSecret(SECRET, "tenant-a"));
  });

  it("does not open for another tenant", () => {
    expect(() => openTotpSecret(sealTotpSecret(SECRET, "tenant-a"), "tenant-b")).toThrow();
  });

  it("seals a platform admin secret for the platform, not for any tenant", () => {
    const sealed = sealTotpSecret(SECRET, null);
    expect(openTotpSecret(sealed, null)).toBe(SECRET);
    expect(() => openTotpSecret(sealed, "tenant-a")).toThrow();
  });
});
