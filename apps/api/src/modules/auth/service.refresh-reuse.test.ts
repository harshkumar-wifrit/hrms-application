// Spec 42 technical closure — refresh-token reuse audit (unit). The database is replaced: this checks which branch a
// presented token takes, what the reuse branch writes and in which transaction, and that the 401 is raised only after
// that transaction has committed. The real-Postgres proof is in integration/sessions.int.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

const mocks = vi.hoisted(() => ({
  refreshToken: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
  },
  txRefreshToken: { updateMany: vi.fn(), create: vi.fn() },
  events: [] as string[],
  writeAudit: vi.fn(),
}));

vi.mock("../../lib/prisma.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/prisma.js")>()),
  platformPrisma: {
    refreshToken: mocks.refreshToken,
    $transaction: async (fn: (tx: unknown) => unknown) => fn({ refreshToken: mocks.txRefreshToken }),
  },
}));

vi.mock("../../lib/audit.js", () => ({ writeAudit: mocks.writeAudit }));

vi.mock("../../lib/auth/auth-transaction.js", () => ({
  inAuthTransaction: async (_tenantId: string | null, fn: (scope: { db: unknown }) => Promise<unknown>) => {
    const result = await fn({ db: { refreshToken: mocks.txRefreshToken, auditLog: {} } });
    mocks.events.push("committed");
    return result;
  },
}));

import { AppError } from "../../lib/errors.js";
import { refresh } from "./service.js";

const NOW = Date.now();
const user = { id: "user-1", tenantId: "tenant-1", role: "hr", status: "active", tenant: { lockoutMinutes: 15, idleTimeoutMinutes: 480 } };

const tokenRow = (overrides: Record<string, unknown> = {}) => ({
  id: "rt-1",
  familyId: "family-1",
  userId: user.id,
  revokedAt: null,
  expiresAt: new Date(NOW + 60_000),
  createdAt: new Date(NOW - 60_000),
  lastUsedAt: new Date(NOW - 1_000),
  user,
  ...overrides,
});

describe("refresh-token reuse audit (unit)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.events.length = 0;
    mocks.txRefreshToken.updateMany.mockResolvedValue({ count: 1 });
    mocks.txRefreshToken.create.mockResolvedValue({});
    mocks.refreshToken.updateMany.mockResolvedValue({ count: 1 });
  });

  it("a rotated token presented again writes auth.refresh_reuse (rotated_token_reused) in a committed transaction, then refuses", async () => {
    mocks.refreshToken.findUnique.mockResolvedValue(tokenRow({ revokedAt: new Date(NOW - 5_000) }));
    mocks.refreshToken.findFirst.mockResolvedValue({ id: "rt-2" }); // a successor exists: it was rotated

    const error = await refresh("raw-token", { userAgent: "ua", ip: "10.0.0.1" }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(401);
    expect(mocks.writeAudit).toHaveBeenCalledTimes(1);
    expect(mocks.writeAudit).toHaveBeenCalledWith(expect.anything(), {
      tenantId: "tenant-1",
      actorUserId: "user-1",
      action: "auth.refresh_reuse",
      recordType: "User",
      recordId: "user-1",
      diff: { reason: { from: null, to: "rotated_token_reused" }, session: { from: null, to: "family-1" } },
    });
    // The family is revoked in the same transaction as the row, and the commit happens before the refusal is thrown.
    expect(mocks.txRefreshToken.updateMany).toHaveBeenCalledWith({
      where: { familyId: "family-1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(mocks.events).toEqual(["committed"]);
  });

  it("a token whose session already ended has no successor and is recorded as session_ended", async () => {
    mocks.refreshToken.findUnique.mockResolvedValue(tokenRow({ revokedAt: new Date(NOW - 5_000) }));
    mocks.refreshToken.findFirst.mockResolvedValue(null);

    await expect(refresh("raw-token", { userAgent: null, ip: null })).rejects.toBeInstanceOf(AppError);
    expect(mocks.writeAudit.mock.calls[0]?.[1]).toMatchObject({ diff: { reason: { from: null, to: "session_ended" } } });
  });

  it("a lost race for the same token is recorded once as concurrent_use", async () => {
    mocks.refreshToken.findUnique.mockResolvedValue(tokenRow());
    mocks.txRefreshToken.updateMany.mockResolvedValue({ count: 0 }); // the other request claimed it first

    await expect(refresh("raw-token", { userAgent: null, ip: null })).rejects.toBeInstanceOf(AppError);
    expect(mocks.writeAudit).toHaveBeenCalledTimes(1);
    expect(mocks.writeAudit.mock.calls[0]?.[1]).toMatchObject({ diff: { reason: { from: null, to: "concurrent_use" } } });
  });

  it("an ordinary rotation issues a new token and writes no reuse row", async () => {
    mocks.refreshToken.findUnique.mockResolvedValue(tokenRow());

    const result = await refresh("raw-token", { userAgent: null, ip: null });

    expect(result.accessToken).toEqual(expect.any(String));
    expect(result.refreshToken).toEqual(expect.any(String));
    expect(mocks.writeAudit).not.toHaveBeenCalled();
    expect(mocks.refreshToken.findFirst).not.toHaveBeenCalled();
  });

  it("an expired token is refused without a reuse row (expiry is not reuse)", async () => {
    mocks.refreshToken.findUnique.mockResolvedValue(tokenRow({ expiresAt: new Date(NOW - 1_000) }));

    await expect(refresh("raw-token", { userAgent: null, ip: null })).rejects.toBeInstanceOf(AppError);
    expect(mocks.writeAudit).not.toHaveBeenCalled();
  });
});
