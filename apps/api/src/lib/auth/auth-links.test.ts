import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET = "unit-test-refresh-secret";
  process.env.WEB_ORIGIN = "https://app.example.com,http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import { describeLinkLifetime, hashLinkToken, issueAuthLink, linkTokenFor, linkUrlFor } from "./auth-links.js";

const fakeDb = () => {
  const created: Array<Record<string, unknown>> = [];
  const db = {
    passwordResetToken: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return data;
      }),
    },
  };
  return { db, created };
};

describe("PLT-008 one-time links", () => {
  it("derives the token from the row id and a secret: same id → same token, different id → different token", async () => {
    expect(await linkTokenFor("abc")).toBe(await linkTokenFor("abc"));
    expect(await linkTokenFor("abc")).not.toBe(await linkTokenFor("abd"));
    expect(await linkTokenFor("abc")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stores only the SHA-256 of the token, never the token or anything that reveals it", async () => {
    const { db, created } = fakeDb();

    const link = await issueAuthLink(db as never, { userId: "u1", purpose: "reset", ttlMinutes: 60 });

    const token = await linkTokenFor(link.id);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ id: link.id, userId: "u1", purpose: "reset", tokenHash: hashLinkToken(token) });
    expect(JSON.stringify(created[0])).not.toContain(token);
    expect(hashLinkToken(token)).not.toBe(token);
  });

  it("expires the link after its lifetime", async () => {
    const { db } = fakeDb();
    const now = new Date("2026-10-24T10:00:00.000Z");

    const reset = await issueAuthLink(db as never, { userId: "u1", purpose: "reset", ttlMinutes: 60, now });
    const invite = await issueAuthLink(db as never, { userId: "u1", purpose: "invite", ttlMinutes: 7 * 24 * 60, now });

    expect(reset.expiresAt.toISOString()).toBe("2026-10-24T11:00:00.000Z");
    expect(invite.expiresAt.toISOString()).toBe("2026-10-31T10:00:00.000Z");
  });

  it("ends every older open link of the same kind for the same person before it creates the new one", async () => {
    const { db } = fakeDb();
    const now = new Date("2026-10-24T10:00:00.000Z");

    await issueAuthLink(db as never, { userId: "u1", purpose: "invite", ttlMinutes: 60, now });

    expect(db.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", purpose: "invite", usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
    const order = [db.passwordResetToken.updateMany.mock.invocationCallOrder[0], db.passwordResetToken.create.mock.invocationCallOrder[0]];
    expect(order[0]).toBeLessThan(order[1]!);
  });

  it("builds the URL for the right page on the portal origin, carrying the token only in the query", async () => {
    const reset = await linkUrlFor("reset", "row-1");
    const invite = await linkUrlFor("invite", "row-1");
    const token = await linkTokenFor("row-1");

    expect(reset).toBe(`https://app.example.com/reset-password?token=${token}`);
    expect(invite).toBe(`https://app.example.com/accept-invite?token=${token}`);
  });

  it("says how long a link lasts in words", () => {
    expect(describeLinkLifetime(60)).toBe("1 hour");
    expect(describeLinkLifetime(120)).toBe("2 hours");
    expect(describeLinkLifetime(7 * 24 * 60)).toBe("7 days");
    expect(describeLinkLifetime(24 * 60)).toBe("1 day");
    expect(describeLinkLifetime(45)).toBe("45 minutes");
  });
});
