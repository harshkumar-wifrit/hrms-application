import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { enqueueMock, loadAccessMock, canReachMock, tenantContext } = vi.hoisted(() => ({
  enqueueMock: vi.fn(),
  loadAccessMock: vi.fn(),
  canReachMock: vi.fn(),
  tenantContext: { current: { tenantId: "tenant-a" } as { tenantId: string } | undefined },
}));

vi.mock("../../jobs/enqueue.js", () => ({ enqueue: enqueueMock }));
// Spec 78 §11: `resolveUsersWithPermission` adds individual Allow holders and keeps only effective holders.
const allowHolderIdsMock = vi.hoisted(() => vi.fn(async (): Promise<string[]> => []));
const keepEffectiveHoldersMock = vi.hoisted(() => vi.fn(async (_client: unknown, ids: readonly string[]): Promise<string[]> => [...ids]));
vi.mock("../access/access.js", () => ({ loadAccess: loadAccessMock, allowHolderIds: allowHolderIdsMock, keepEffectiveHolders: keepEffectiveHoldersMock }));
vi.mock("../access/scope.js", () => ({ canReachEmployee: canReachMock }));
vi.mock("../tenant-scope.js", () => ({ getTenantContext: () => tenantContext.current }));

import { cleanData, effectiveChoice, EMAIL_JOB_TYPE, emailJobKey, isAppPath, notify, NotifyError, resolveUsersWithPermission } from "./notify.js";
import { getNotificationType } from "./notification-types.js";
import type { TenantTransactionClient } from "../tenant-scope.js";

type User = { id: string; email: string; employeeId: string | null };
type Preference = { userId: string; type: string | null; category: string | null; inApp: boolean; email: boolean };

type TenantRow = {
  timezone: string;
  notifyQuietHoursEnabled: boolean;
  notifyQuietFrom: string;
  notifyQuietTo: string;
  notifyDigestDefault: boolean;
  notifyDigestSendAt: string;
};
type UserSettingRow = { userId: string; quietMode: "company" | "custom" | "off"; quietFrom: string | null; quietTo: string | null; digestEnabled: boolean | null };

const makeTx = (state: {
  users?: User[];
  preferences?: Preference[];
  overrides?: { channel: string; subject: string; body: string }[];
  tenant?: TenantRow;
  userSettings?: UserSettingRow[];
}) => {
  const tx = {
    // Spec 45: read only for a type that is neither urgent nor immediate.
    tenant: { findUnique: vi.fn(async () => state.tenant ?? null) },
    notificationUserSetting: { findMany: vi.fn(async () => state.userSettings ?? []) },
    user: { findMany: vi.fn(async (args: { where: { id: { in: string[] } } }) => (state.users ?? []).filter((user) => args.where.id.in.includes(user.id))) },
    notificationPreference: { findMany: vi.fn(async () => state.preferences ?? []) },
    notificationTemplateOverride: { findMany: vi.fn(async () => state.overrides ?? []) },
    notification: { createMany: vi.fn(async (_args: unknown) => ({ count: 0 })) },
    notificationDelivery: { createMany: vi.fn(async (_args: unknown) => ({ count: 0 })) },
    userRole: { findMany: vi.fn() },
  };
  return tx;
};

const asTx = (tx: ReturnType<typeof makeTx>): TenantTransactionClient => tx as unknown as TenantTransactionClient;

const asha: User = { id: "u-asha", email: "asha@example.com", employeeId: "e-asha" };
const ravi: User = { id: "u-ravi", email: "ravi@example.com", employeeId: "e-ravi" };

const baseParams = { tenantId: "tenant-a", type: "NT-01", data: { requesterName: "Meera", requestType: "leave" } } as const;

const createdRows = (tx: ReturnType<typeof makeTx>) => (tx.notification.createMany.mock.calls[0]?.[0] as unknown as { data: Record<string, unknown>[] } | undefined)?.data ?? [];
const deliveryRows = (tx: ReturnType<typeof makeTx>) => (tx.notificationDelivery.createMany.mock.calls[0]?.[0] as unknown as { data: Record<string, unknown>[] } | undefined)?.data ?? [];

beforeEach(() => {
  enqueueMock.mockReset();
  loadAccessMock.mockReset();
  canReachMock.mockReset();
  tenantContext.current = { tenantId: "tenant-a" };
});

describe("effectiveChoice (NTF-002)", () => {
  const nt01 = getNotificationType("NT-01")!;
  const nt06 = getNotificationType("NT-06")!;

  it("is everything on when the user has chosen nothing", () => {
    expect(effectiveChoice(nt01, [])).toEqual({ inApp: true, email: true });
  });

  it("uses the user's row for the type, which wins over their row for the category", () => {
    const rows = [
      { type: null, category: "approval" as const, inApp: true, email: false },
      { type: "NT-01", category: null, inApp: false, email: true },
    ];
    expect(effectiveChoice(nt01, rows)).toEqual({ inApp: false, email: true });
  });

  it("falls back to the category row when there is none for the type", () => {
    expect(effectiveChoice(nt01, [{ type: null, category: "approval", inApp: true, email: false }])).toEqual({ inApp: true, email: false });
  });

  it("ignores a row about another type or category", () => {
    expect(effectiveChoice(nt01, [{ type: "NT-02", category: null, inApp: false, email: false }])).toEqual({ inApp: true, email: true });
  });

  it("a mandatory category is always on, whatever a stored row says", () => {
    expect(effectiveChoice(nt06, [{ type: "NT-06", category: null, inApp: false, email: false }])).toEqual({ inApp: true, email: true });
    expect(effectiveChoice(nt06, [{ type: null, category: "security", inApp: false, email: false }])).toEqual({ inApp: true, email: true });
  });
});

describe("cleanData: only the type's whitelisted variables", () => {
  const nt01 = getNotificationType("NT-01")!;

  it("refuses a variable the type does not list, naming it and the allowed ones", () => {
    expect(() => cleanData(nt01, { requesterName: "Meera", salary: 90000 })).toThrow(NotifyError);
    expect(() => cleanData(nt01, { salary: 90000 })).toThrow(/does not accept 'salary'.*requesterName, requestType/);
  });

  it("flattens control characters and trims, and caps a long value", () => {
    const cleaned = cleanData(nt01, { requesterName: "  Meera\r\nBcc: x@example.com\t ", requestType: "x".repeat(900) });
    expect(cleaned.requesterName).toBe("Meera Bcc: x@example.com");
    expect(String(cleaned.requestType)).toHaveLength(500);
    expect(String(cleaned.requestType).endsWith("…")).toBe(true);
  });

  it("passes numbers, booleans and null through", () => {
    expect(cleanData(getNotificationType("NT-02")!, { thresholdPercent: 90 })).toEqual({ thresholdPercent: 90 });
  });
});

describe("isAppPath", () => {
  it.each(["/", "/notifications", "/core-hr/employees/abc123", "/settings?tab=delivery-log", "/a/b?x=1&y=2#top"])("accepts %s", (link) => {
    expect(isAppPath(link)).toBe(true);
  });

  it.each(["https://evil.example/x", "//evil.example/x", "javascript:alert(1)", "notifications", "/a b", "/<script>", `/${"a".repeat(400)}`, ""])(
    "rejects %s",
    (link) => {
      expect(isAppPath(link)).toBe(false);
    },
  );
});

describe("notify: refusing what a caller must not do", () => {
  it("an unknown type", async () => {
    await expect(notify(asTx(makeTx({})), { ...baseParams, type: "NT-99", recipients: ["u-asha"] })).rejects.toThrow(/Unknown notification type/);
  });

  it("outside the tenant's own context, or for another tenant", async () => {
    tenantContext.current = undefined;
    await expect(notify(asTx(makeTx({})), { ...baseParams, recipients: [] })).rejects.toThrow(/inside its own tenant/);
    tenantContext.current = { tenantId: "tenant-b" };
    await expect(notify(asTx(makeTx({})), { ...baseParams, recipients: [] })).rejects.toThrow(/inside its own tenant/);
  });

  it("a link that is not a path inside the app", async () => {
    await expect(notify(asTx(makeTx({})), { ...baseParams, recipients: ["u-asha"], link: "https://evil.example" })).rejects.toThrow(/path inside the app/);
  });

  it("data outside the whitelist, so a salary figure cannot even be passed", async () => {
    await expect(
      notify(asTx(makeTx({})), { ...baseParams, recipients: ["u-asha"], data: { requesterName: "Meera", salary: 90000 } }),
    ).rejects.toThrow(NotifyError);
  });

  it("writes nothing for an empty recipient list", async () => {
    const tx = makeTx({});
    expect(await notify(asTx(tx), { ...baseParams, recipients: [] })).toEqual({ created: [], skipped: [] });
    expect(tx.user.findMany).not.toHaveBeenCalled();
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });
});

describe("notify: who is told", () => {
  it("writes the in-app row, one email delivery and one job per recipient, with the link and rendered text", async () => {
    const tx = makeTx({ users: [asha, ravi] });

    const result = await notify(asTx(tx), { ...baseParams, recipients: ["u-asha", "u-ravi"], link: "/core-hr/employees/e-meera" });

    expect(result.skipped).toEqual([]);
    expect(result.created.map((entry) => entry.userId)).toEqual(["u-asha", "u-ravi"]);

    const rows = createdRows(tx);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      tenantId: "tenant-a",
      userId: "u-asha",
      type: "NT-01",
      category: "approval",
      title: "leave request from Meera",
      link: "/core-hr/employees/e-meera",
      inApp: true,
      data: { requesterName: "Meera", requestType: "leave" },
    });

    const deliveries = deliveryRows(tx);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]).toMatchObject({ channel: "email", status: "queued", notificationId: rows[0]!.id });

    expect(enqueueMock).toHaveBeenCalledTimes(2);
    expect(enqueueMock.mock.calls[0]![1]).toEqual({
      type: EMAIL_JOB_TYPE,
      tenantId: "tenant-a",
      payload: { deliveryId: deliveries[0]!.id },
      idempotencyKey: emailJobKey(String(deliveries[0]!.id), 0),
    });
  });

  it("passes the job the transaction it was given, so the job commits or rolls back with the notice", async () => {
    const tx = makeTx({ users: [asha] });
    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });
    expect(enqueueMock.mock.calls[0]![0]).toBe(tx);
  });

  it("tells each person once, however often they are listed", async () => {
    const tx = makeTx({ users: [asha] });
    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha", "u-asha"] });
    expect(createdRows(tx)).toHaveLength(1);
  });

  it("skips a user who is not in this tenant or is disabled (the query hides both), without failing", async () => {
    const tx = makeTx({ users: [asha] });
    const result = await notify(asTx(tx), { ...baseParams, recipients: ["u-asha", "u-other-tenant"] });
    expect(result.skipped).toEqual([{ userId: "u-other-tenant", reason: "unknown_recipient" }]);
    expect(tx.user.findMany).toHaveBeenCalledWith({ where: { id: { in: ["u-asha", "u-other-tenant"] }, status: { not: "disabled" } }, select: expect.any(Object) });
    expect(createdRows(tx)).toHaveLength(1);
  });

  it("a recipient who cannot see the employee the notice is about is not told", async () => {
    loadAccessMock.mockResolvedValue({ marker: "access" });
    const tx = makeTx({ users: [asha, ravi] });

    canReachMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const result = await notify(asTx(tx), { ...baseParams, recipients: ["u-asha", "u-ravi"], visibility: { permission: "approval:act", employeeId: "e-meera" } });

    expect(result.created.map((entry) => entry.userId)).toEqual(["u-asha"]);
    expect(result.skipped).toEqual([{ userId: "u-ravi", reason: "no_access" }]);
    expect(canReachMock).toHaveBeenCalledWith(tx, { marker: "access" }, "approval:act", "e-meera");
  });

  it("does not check visibility when the notice is not about an employee", async () => {
    const tx = makeTx({ users: [asha] });
    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });
    expect(loadAccessMock).not.toHaveBeenCalled();
    expect(canReachMock).not.toHaveBeenCalled();
  });
});

describe("notify: preferences (NTF-002)", () => {
  it("AC: email disabled for the type → the in-app notice still appears, no delivery and no job", async () => {
    const tx = makeTx({ users: [asha], preferences: [{ userId: "u-asha", type: "NT-01", category: null, inApp: true, email: false }] });

    const result = await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });

    expect(result.created).toEqual([{ notificationId: expect.any(String), userId: "u-asha", emailDeliveryId: null }]);
    expect(createdRows(tx)[0]).toMatchObject({ userId: "u-asha", inApp: true });
    expect(tx.notificationDelivery.createMany).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("in-app off and email on → a hidden row so the email has something to point at", async () => {
    const tx = makeTx({ users: [asha], preferences: [{ userId: "u-asha", type: null, category: "approval", inApp: false, email: true }] });

    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });

    expect(createdRows(tx)[0]).toMatchObject({ inApp: false });
    expect(deliveryRows(tx)).toHaveLength(1);
    expect(enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("both off for a non-mandatory type → nobody is told, and nothing is written", async () => {
    const tx = makeTx({ users: [asha], preferences: [{ userId: "u-asha", type: "NT-01", category: null, inApp: false, email: false }] });

    const result = await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });

    expect(result.skipped).toEqual([{ userId: "u-asha", reason: "preference" }]);
    expect(tx.notification.createMany).not.toHaveBeenCalled();
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("applies each recipient's own preferences", async () => {
    const tx = makeTx({
      users: [asha, ravi],
      preferences: [{ userId: "u-ravi", type: "NT-01", category: null, inApp: true, email: false }],
    });

    const result = await notify(asTx(tx), { ...baseParams, recipients: ["u-asha", "u-ravi"] });

    expect(result.created.find((entry) => entry.userId === "u-asha")?.emailDeliveryId).toEqual(expect.any(String));
    expect(result.created.find((entry) => entry.userId === "u-ravi")?.emailDeliveryId).toBeNull();
  });

  it("a mandatory type ignores any stored 'off'", async () => {
    const tx = makeTx({ users: [asha], preferences: [{ userId: "u-asha", type: "NT-06", category: null, inApp: false, email: false }] });

    await notify(asTx(tx), { tenantId: "tenant-a", type: "NT-06", recipients: ["u-asha"], data: { changeSummary: "The role X was assigned to you." } });

    expect(createdRows(tx)[0]).toMatchObject({ inApp: true, category: "security" });
    expect(deliveryRows(tx)).toHaveLength(1);
  });

  it("an email-only type (NT-05) writes a hidden row and a delivery", async () => {
    const tx = makeTx({ users: [asha] });

    await notify(asTx(tx), { tenantId: "tenant-a", type: "NT-05", recipients: ["u-asha"], data: { userName: "Asha", event: "Your account was created" } });

    expect(createdRows(tx)[0]).toMatchObject({ inApp: false, type: "NT-05" });
    expect(deliveryRows(tx)).toHaveLength(1);
  });

  it("a recipient without an email address gets the in-app notice only", async () => {
    const tx = makeTx({ users: [{ ...asha, email: " " }] });
    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });
    expect(createdRows(tx)).toHaveLength(1);
    expect(tx.notificationDelivery.createMany).not.toHaveBeenCalled();
  });
});

describe("notify: the tenant's template override (NTF-001)", () => {
  it("renders the in-app text from the override, limited to the whitelist", async () => {
    const tx = makeTx({
      users: [asha],
      overrides: [{ channel: "in_app", subject: "{{requesterName}} needs you ({{requestType}})", body: "Please decide. {{salary}}" }],
    });

    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });

    expect(createdRows(tx)[0]).toMatchObject({ title: "Meera needs you (leave)", body: "Please decide." });
  });

  it("an email override does not change the stored in-app text", async () => {
    const tx = makeTx({ users: [asha], overrides: [{ channel: "email", subject: "Email only", body: "Email only" }] });

    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });

    expect(createdRows(tx)[0]).toMatchObject({ title: "leave request from Meera" });
  });
});

describe("resolveUsersWithPermission", () => {
  it("asks for active users holding an active role that grants the permission at any scope, once each", async () => {
    const userRole = { findMany: vi.fn(async () => [{ userId: "u-1" }, { userId: "u-2" }, { userId: "u-1" }]) };
    // Decision OWN-1: no owner recorded here.
    const tenant = { findUnique: vi.fn(async () => null) };

    expect(await resolveUsersWithPermission({ userRole, tenant } as never, "settings:manage")).toEqual(["u-1", "u-2"]);
    expect(userRole.findMany).toHaveBeenCalledWith({
      where: {
        role: { status: "active", grants: { some: { permission: "settings:manage", scope: { not: "none" } } } },
        user: { status: { not: "disabled" } },
      },
      select: { userId: true },
    });
    expect(allowHolderIdsMock).toHaveBeenCalledWith({ userRole, tenant }, "settings:manage");
    expect(keepEffectiveHoldersMock).toHaveBeenCalledWith({ userRole, tenant }, ["u-1", "u-2"], expect.any(Function));
  });

  it("spec 78 §11: adds active individual Allow holders and drops anyone the effective check rejects (an individual Deny)", async () => {
    const userRole = { findMany: vi.fn(async () => [{ userId: "u-1" }, { userId: "u-denied" }]) };
    const user = { findMany: vi.fn(async () => [{ id: "u-allowed" }]) };
    allowHolderIdsMock.mockResolvedValueOnce(["u-allowed", "u-disabled"]);
    keepEffectiveHoldersMock.mockImplementationOnce(async (_client, ids) => ids.filter((id) => id !== "u-denied"));

    const tenant = { findUnique: vi.fn(async () => null) };
    expect(await resolveUsersWithPermission({ userRole, user, tenant } as never, "settings:manage")).toEqual(["u-1", "u-allowed"]);
    expect(user.findMany).toHaveBeenCalledWith({ where: { id: { in: ["u-allowed", "u-disabled"] }, status: { not: "disabled" } }, select: { id: true } });
  });

  it("OWN-1: adds the organization owner, who holds every owner permission through ownership rather than a role", async () => {
    const userRole = { findMany: vi.fn(async () => [{ userId: "u-1" }]) };
    const user = { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => ({ id: "u-owner" })) };
    const tenant = { findUnique: vi.fn(async () => ({ ownerUserId: "u-owner" })) };

    expect(await resolveUsersWithPermission({ userRole, user, tenant } as never, "resignation:manage")).toEqual(["u-1", "u-owner"]);
    expect(tenant.findUnique).toHaveBeenCalledWith({ where: { id: "tenant-a" }, select: { ownerUserId: true } });
    expect(user.findFirst).toHaveBeenCalledWith({ where: { id: "u-owner", status: { not: "disabled" } }, select: { id: true } });
  });

  it("OWN-1: does not add the owner for personal self-service, which the owner does not hold", async () => {
    const userRole = { findMany: vi.fn(async () => [{ userId: "u-1" }]) };
    const tenant = { findUnique: vi.fn(async () => ({ ownerUserId: "u-owner" })) };

    expect(await resolveUsersWithPermission({ userRole, tenant } as never, "resignation:submit")).toEqual(["u-1"]);
    expect(tenant.findUnique).not.toHaveBeenCalled();
  });
});

// ── Spec 45: the email plan ─────────────────────────────────────────────────────────────────────
describe("notify() plans each email: now, held for quiet hours, or the daily digest (spec 45)", () => {
  const QUIET_ON: TenantRow = {
    timezone: "Asia/Kolkata",
    notifyQuietHoursEnabled: true,
    notifyQuietFrom: "21:00",
    notifyQuietTo: "08:00",
    notifyDigestDefault: false,
    notifyDigestSendAt: "08:30",
  };
  const AT_2230_IST = new Date("2026-12-03T17:00:00Z");
  const NT02 = { tenantId: "tenant-a", type: "NT-02", data: { requesterName: "Meera", requestType: "leave", thresholdPercent: 50 } } as const;
  const NT12 = { tenantId: "tenant-a", type: "NT-12", data: { documentType: "Passport", employeeName: "Asha", expiresOn: "1 Jan 2027", daysLeft: 15 } } as const;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT_2230_IST);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("spec 45 test 2: a normal notice at 22:30 — in-app row now, email delivery held until 08:00 and its job runs then", async () => {
    const tx = makeTx({ users: [asha], tenant: QUIET_ON });

    await notify(asTx(tx), { ...NT02, recipients: ["u-asha"] });

    expect(createdRows(tx)).toHaveLength(1);
    expect(createdRows(tx)[0]).toMatchObject({ inApp: true });
    expect(deliveryRows(tx)[0]).toMatchObject({ status: "queued", heldUntil: new Date("2026-12-04T02:30:00Z") });
    expect(enqueueMock).toHaveBeenCalledWith(tx, expect.objectContaining({ type: EMAIL_JOB_TYPE, runAt: new Date("2026-12-04T02:30:00Z") }));
  });

  it("spec 45 test 2: an urgent one (password reset, NT-05) goes at once and reads no settings", async () => {
    const tx = makeTx({ users: [asha], tenant: QUIET_ON });

    await notify(asTx(tx), { tenantId: "tenant-a", type: "NT-05", recipients: ["u-asha"], data: { userName: "Asha", event: "Your password was reset" } });

    expect(deliveryRows(tx)[0]).not.toHaveProperty("heldUntil");
    expect(enqueueMock.mock.calls[0]![1]).not.toHaveProperty("runAt");
    expect(tx.tenant.findUnique).not.toHaveBeenCalled();
  });

  it("spec 45 test 4: NT-01 (PRD 'Immediately') is emailed at once even with quiet hours and the digest on", async () => {
    const tx = makeTx({ users: [asha], tenant: { ...QUIET_ON, notifyDigestDefault: true } });

    await notify(asTx(tx), { ...baseParams, recipients: ["u-asha"] });

    expect(deliveryRows(tx)[0]).not.toHaveProperty("heldUntil");
    expect(deliveryRows(tx)[0]).not.toHaveProperty("digestPending");
    expect(enqueueMock).toHaveBeenCalledTimes(1);
  });

  it("a low notice for a user with the digest on is left for the digest: delivery marked, no job", async () => {
    const tx = makeTx({ users: [asha, ravi], tenant: QUIET_ON, userSettings: [{ userId: "u-asha", quietMode: "company", quietFrom: null, quietTo: null, digestEnabled: true }] });

    await notify(asTx(tx), { ...NT12, recipients: ["u-asha", "u-ravi"] });

    const [ashaDelivery, raviDelivery] = deliveryRows(tx);
    expect(ashaDelivery).toMatchObject({ digestPending: true });
    expect(ashaDelivery).not.toHaveProperty("heldUntil");
    // Ravi follows the company: digest off, quiet hours on → held, with a job.
    expect(raviDelivery).toMatchObject({ heldUntil: new Date("2026-12-04T02:30:00Z") });
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock.mock.calls[0]![1]).toMatchObject({ payload: { deliveryId: raviDelivery!.id } });
  });

  it("the company default switches the digest on for users who have not chosen", async () => {
    const tx = makeTx({ users: [asha], tenant: { ...QUIET_ON, notifyDigestDefault: true } });

    await notify(asTx(tx), { ...NT12, recipients: ["u-asha"] });

    expect(deliveryRows(tx)[0]).toMatchObject({ digestPending: true });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it("a user's own quiet hours ('off', or their own window) override the company's", async () => {
    const tx = makeTx({
      users: [asha, ravi],
      tenant: QUIET_ON,
      userSettings: [
        { userId: "u-asha", quietMode: "off", quietFrom: null, quietTo: null, digestEnabled: null },
        { userId: "u-ravi", quietMode: "custom", quietFrom: "22:00", quietTo: "09:00", digestEnabled: null },
      ],
    });

    await notify(asTx(tx), { ...NT02, recipients: ["u-asha", "u-ravi"] });

    expect(deliveryRows(tx)[0]).not.toHaveProperty("heldUntil");
    expect(deliveryRows(tx)[1]).toMatchObject({ heldUntil: new Date("2026-12-04T03:30:00Z") }); // 09:00 IST
  });

  it("defaults change nothing: quiet hours off and digest off → every email goes at once, as in spec 30", async () => {
    const tx = makeTx({ users: [asha], tenant: { ...QUIET_ON, notifyQuietHoursEnabled: false } });

    await notify(asTx(tx), { ...NT12, recipients: ["u-asha"] });

    expect(deliveryRows(tx)[0]).not.toHaveProperty("heldUntil");
    expect(deliveryRows(tx)[0]).not.toHaveProperty("digestPending");
    expect(enqueueMock.mock.calls[0]![1]).not.toHaveProperty("runAt");
  });

  it("§6.3 acceptance: email switched off → the in-app row is still written, with no delivery", async () => {
    const tx = makeTx({ users: [asha], tenant: QUIET_ON, preferences: [{ userId: "u-asha", type: "NT-02", category: null, inApp: true, email: false }] });

    await notify(asTx(tx), { ...NT02, recipients: ["u-asha"] });

    expect(createdRows(tx)).toHaveLength(1);
    expect(tx.notificationDelivery.createMany).not.toHaveBeenCalled();
  });
});
