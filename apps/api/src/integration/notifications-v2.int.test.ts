// Spec 45 — notifications v2 against real Postgres (NTF-001 editor, NTF-003 digest, §6.3 quiet hours and acceptance):
// company settings and their audit, the user's own quiet hours and digest, held email, the daily digest end to end
// (idempotent, concurrent, missed-run recovery, no empty email, tenant isolation), the template editor's rules, and the
// guards (403 without settings:manage, another tenant's data never visible or changed).
// No email leaves the machine: the digest is sent with this file's own capturing provider, and every send job is parked.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { EMAIL_JOB_TYPE, notify } from "../lib/notify/notify.js";
import { localDateAndMinute } from "../lib/notify/quiet-hours.js";
import type { EmailMessage, EmailProvider } from "../lib/notify/email-provider.js";
import { DIGEST_EMAIL_JOB_TYPE, deliverDigest, runDigestTick } from "../modules/notifications/digest-job.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const SETTINGS = "/api/settings/notification-settings";
const TEMPLATES = "/api/settings/notification-templates";
const PREFERENCES = "/api/notifications/preferences";
const DELIVERIES = "/api/settings/notification-deliveries";

type SettingsBody = { settings: { quietHoursEnabled: boolean; quietFrom: string; quietTo: string; digestDefault: boolean; digestSendAt: string }; timeZone: string };
type PreferencesBody = {
  items: { type: string; mandatory: boolean; email: boolean; deliveryPriority: string; immediate: boolean }[];
  quietHours: { mode: string; from: string | null; to: string | null; company: { enabled: boolean; from: string; to: string } };
  digest: { enabled: boolean; followsCompany: boolean; companyDefault: boolean; sendAt: string };
  timeZone: string;
};
type TemplateItem = { type: string; channel: string; subject: string; body: string; isOverridden: boolean; deliveryPriority: string; category: string; sampleData: Record<string, string> };
type DeliveryListBody = { items: { id: string; status: string; heldUntil: string | null; inDigest: boolean; notification: { type: string } }[] };

const captureProvider = (): EmailProvider & { sent: EmailMessage[] } => {
  const sent: EmailMessage[] = [];
  return {
    name: "capture",
    sent,
    send: async (message) => {
      sent.push(message);
      return { providerMessageId: `capture-${sent.length}` };
    },
  };
};

const put = <T = unknown>(client: ApiClient, path: string, body: unknown) => client.request<T>("PUT", path, { body });

const hhmm = (minute: number): string => {
  const m = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

const DOC = (n: number) => ({ documentType: `Visa ${n}`, employeeName: "Asha", expiresOn: "28 Dec 2026", daysLeft: 15 });
const DAY = 24 * 60 * 60 * 1000;

describe("Spec 45 notifications v2", () => {
  let server: TestServer;
  let a: TestTenant;
  let b: TestTenant;
  let admin: TestUser;
  let employee: TestUser;
  let bAdmin: TestUser;
  let adminClient: ApiClient;
  let employeeClient: ApiClient;
  let bAdminClient: ApiClient;

  const raise = (tenant: TestTenant, params: Omit<Parameters<typeof notify>[1], "tenantId">) =>
    inTenant(tenant.id, () => tenantTransaction((tx) => notify(tx, { tenantId: tenant.id, ...params })));

  const deliveryOf = (notificationId: string) => ownerPrisma.notificationDelivery.findFirstOrThrow({ where: { notificationId } });

  const auditRows = (tenant: TestTenant, action: string) => ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, action }, orderBy: { createdAt: "asc" } });

  const setCompany = (tenant: TestTenant, values: Partial<SettingsBody["settings"]>) =>
    ownerPrisma.tenant.update({
      where: { id: tenant.id },
      data: {
        ...(values.quietHoursEnabled !== undefined ? { notifyQuietHoursEnabled: values.quietHoursEnabled } : {}),
        ...(values.quietFrom ? { notifyQuietFrom: values.quietFrom } : {}),
        ...(values.quietTo ? { notifyQuietTo: values.quietTo } : {}),
        ...(values.digestDefault !== undefined ? { notifyDigestDefault: values.digestDefault } : {}),
        ...(values.digestSendAt ? { notifyDigestSendAt: values.digestSendAt } : {}),
      },
    });

  /** Pretend the user's pending digest deliveries were raised `days` ago — before today's send time. */
  const backdate = (userId: string, days: number) =>
    ownerPrisma.notificationDelivery.updateMany({
      where: { notification: { userId }, digestPending: true, digestId: null },
      data: { createdAt: new Date(Date.now() - days * DAY) },
    });

  beforeAll(async () => {
    server = await startTestServer();
    a = await createTenant();
    b = await createTenant({ timezone: "America/New_York" });
    ({ user: admin } = await createUser(a, Role.TenantAdmin));
    ({ user: employee } = await createUser(a, Role.Employee));
    ({ user: bAdmin } = await createUser(b, Role.TenantAdmin));
    adminClient = createClient(server.baseUrl, tokenFor(admin));
    employeeClient = createClient(server.baseUrl, tokenFor(employee));
    bAdminClient = createClient(server.baseUrl, tokenFor(bAdmin));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── Company settings ───────────────────────────────────────────────────────────────────────
  describe("company settings (Settings → Notifications)", () => {
    it("start with quiet hours and the digest default OFF, so nothing changes for an existing company", async () => {
      const res = await adminClient.get<SettingsBody>(SETTINGS);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        settings: { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00", digestDefault: false, digestSendAt: "08:30" },
        timeZone: "Asia/Kolkata",
      });
    });

    it("are saved and audited as notification_settings.update with only the changed fields; an unchanged save writes nothing", async () => {
      const before = (await auditRows(a, "notification_settings.update")).length;
      const body = { quietHoursEnabled: true, quietFrom: "22:00", quietTo: "07:00", digestDefault: false, digestSendAt: "08:30" };

      const saved = await put<SettingsBody>(adminClient, SETTINGS, body);
      expect(saved.status).toBe(200);
      expect(saved.body.settings).toEqual(body);

      const rows = await auditRows(a, "notification_settings.update");
      expect(rows).toHaveLength(before + 1);
      expect(rows.at(-1)).toMatchObject({ actorUserId: admin.id, recordType: "Tenant", recordId: a.id });
      expect(rows.at(-1)!.diff).toEqual({
        quietHoursEnabled: { from: false, to: true },
        quietFrom: { from: "21:00", to: "22:00" },
        quietTo: { from: "08:00", to: "07:00" },
      });

      expect((await put(adminClient, SETTINGS, body)).status).toBe(200);
      expect(await auditRows(a, "notification_settings.update")).toHaveLength(before + 1);
      await setCompany(a, { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00" });
    });

    it("refuse equal times and a digest time off the quarter hour (400, naming the field)", async () => {
      const equal = await put<ErrorBody>(adminClient, SETTINGS, { quietHoursEnabled: true, quietFrom: "21:00", quietTo: "21:00", digestDefault: false, digestSendAt: "08:30" });
      expect(equal.status).toBe(400);
      expect(equal.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "quietTo" });
      const offQuarter = await put<ErrorBody>(adminClient, SETTINGS, { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00", digestDefault: false, digestSendAt: "08:10" });
      expect(offQuarter.status).toBe(400);
      expect(offQuarter.body.error.field).toBe("digestSendAt");
    });

    it("are settings:manage only: an employee gets 403 on read and write, and nothing changes", async () => {
      expect((await employeeClient.get(SETTINGS)).status).toBe(403);
      const write = await put(employeeClient, SETTINGS, { quietHoursEnabled: true, quietFrom: "21:00", quietTo: "08:00", digestDefault: true, digestSendAt: "08:30" });
      expect(write.status).toBe(403);
      expect((await ownerPrisma.tenant.findUniqueOrThrow({ where: { id: a.id } })).notifyDigestDefault).toBe(false);
    });

    it("are per company: B's admin sees and changes only B's", async () => {
      await put(bAdminClient, SETTINGS, { quietHoursEnabled: true, quietFrom: "20:00", quietTo: "06:00", digestDefault: true, digestSendAt: "09:00" });
      expect((await bAdminClient.get<SettingsBody>(SETTINGS)).body).toMatchObject({ settings: { digestDefault: true, digestSendAt: "09:00" }, timeZone: "America/New_York" });
      expect((await adminClient.get<SettingsBody>(SETTINGS)).body.settings).toMatchObject({ quietHoursEnabled: false, digestDefault: false, digestSendAt: "08:30" });
      await setCompany(b, { quietHoursEnabled: false, digestDefault: false, digestSendAt: "08:30" });
    });
  });

  // ── The user's own preferences ─────────────────────────────────────────────────────────────
  describe("the user's own quiet hours and digest", () => {
    it("shows company defaults, then the user's own choice; mandatory email stays locked", async () => {
      const { user } = await createUser(a, Role.Employee);
      const client = createClient(server.baseUrl, tokenFor(user));

      const initial = await client.get<PreferencesBody>(PREFERENCES);
      expect(initial.body.quietHours).toEqual({ mode: "company", from: null, to: null, company: { enabled: false, from: "21:00", to: "08:00" } });
      expect(initial.body.digest).toEqual({ enabled: false, followsCompany: true, companyDefault: false, sendAt: "08:30" });
      expect(initial.body.items.find((item) => item.type === "NT-12")).toMatchObject({ deliveryPriority: "low", immediate: false });

      const changed = await client.patch<PreferencesBody>(PREFERENCES, { quietHours: { mode: "custom", from: "23:00", to: "06:30" }, digest: { enabled: true } });
      expect(changed.status).toBe(200);
      expect(changed.body.quietHours).toMatchObject({ mode: "custom", from: "23:00", to: "06:30" });
      expect(changed.body.digest).toMatchObject({ enabled: true, followsCompany: false });

      const back = await client.patch<PreferencesBody>(PREFERENCES, { quietHours: { mode: "company", from: "22:00", to: "05:00" }, digest: { enabled: null } });
      expect(back.body.quietHours).toMatchObject({ mode: "company", from: null, to: null });
      expect(back.body.digest).toMatchObject({ enabled: false, followsCompany: true });
      expect(await ownerPrisma.notificationUserSetting.count({ where: { userId: user.id } })).toBe(1);

      const refused = await client.patch<ErrorBody>(PREFERENCES, { changes: [{ category: "security", email: false }], digest: { enabled: true } });
      expect(refused.status).toBe(400);
      // The whole request is refused: the digest switch did not change either.
      expect((await client.get<PreferencesBody>(PREFERENCES)).body.digest.followsCompany).toBe(true);
    });

    it("refuses a custom window without both times", async () => {
      const res = await employeeClient.patch<ErrorBody>(PREFERENCES, { quietHours: { mode: "custom", from: "22:00" } });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe("Enter both a start and an end time");
    });
  });

  // ── Quiet hours ────────────────────────────────────────────────────────────────────────────
  describe("§6.3 quiet hours: email only, never the in-app notice", () => {
    it("acceptance: a manager with email off still gets the in-app approval notice, and no email", async () => {
      const { user: manager } = await createUser(a, Role.Manager);
      await createClient(server.baseUrl, tokenFor(manager)).patch(PREFERENCES, { changes: [{ type: "NT-01", email: false }] });

      const result = await raise(a, { type: "NT-01", recipients: [manager.id], data: { requesterName: "Meera", requestType: "leave" } });

      expect(result.created).toEqual([{ notificationId: expect.any(String), userId: manager.id, emailDeliveryId: null }]);
      expect(await ownerPrisma.notification.findUniqueOrThrow({ where: { id: result.created[0]!.notificationId } })).toMatchObject({ inApp: true, type: "NT-01" });
      expect(await ownerPrisma.notificationDelivery.count({ where: { notificationId: result.created[0]!.notificationId } })).toBe(0);
    });

    it("test 2: inside the window a normal email is held until it ends (in-app written now); urgent and immediate go at once", async () => {
      const { user } = await createUser(a, Role.Employee);
      const { minute } = localDateAndMinute(new Date(), "Asia/Kolkata");
      // A window around "now" on A's wall clock, ending two hours from now.
      await setCompany(a, { quietHoursEnabled: true, quietFrom: hhmm(minute - 60), quietTo: hhmm(minute + 120) });
      try {
        const before = Date.now();
        const normal = await raise(a, { type: "NT-02", recipients: [user.id], data: { requesterName: "Meera", requestType: "leave", thresholdPercent: 50 } });
        const urgent = await raise(a, { type: "NT-06", recipients: [user.id], data: { changeSummary: "You were given a role." } });
        const immediate = await raise(a, { type: "NT-04", recipients: [user.id], data: { requestType: "leave", decision: "approved", decidedBy: "Priya" } });

        const held = await deliveryOf(normal.created[0]!.notificationId);
        expect(held.status).toBe("queued");
        // Released at the end of the window: within a minute of two hours from now (the window is on whole minutes).
        expect(held.heldUntil!.getTime()).toBeGreaterThan(before + 118 * 60_000);
        expect(held.heldUntil!.getTime()).toBeLessThanOrEqual(before + 121 * 60_000);
        expect(localDateAndMinute(held.heldUntil!, "Asia/Kolkata").minute).toBe((minute + 120) % 1440);
        // The in-app notice is there at once.
        expect((await ownerPrisma.notification.findUniqueOrThrow({ where: { id: normal.created[0]!.notificationId } })).inApp).toBe(true);
        expect(await ownerPrisma.job.count({ where: { tenantId: a.id, type: EMAIL_JOB_TYPE, payload: { equals: { deliveryId: held.id } } } })).toBe(1);

        expect((await deliveryOf(urgent.created[0]!.notificationId)).heldUntil).toBeNull();
        expect((await deliveryOf(immediate.created[0]!.notificationId)).heldUntil).toBeNull();

        // The delivery log shows it queued and held.
        const log = await adminClient.get<DeliveryListBody>(`${DELIVERIES}?status=queued`);
        expect(log.body.items.find((item) => item.id === held.id)).toMatchObject({ status: "queued", heldUntil: held.heldUntil!.toISOString(), inDigest: false });
      } finally {
        await setCompany(a, { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00" });
      }
    });

    it("a user's 'off' beats the company's window; quiet hours do not touch another company", async () => {
      const { user } = await createUser(a, Role.Employee);
      await createClient(server.baseUrl, tokenFor(user)).patch(PREFERENCES, { quietHours: { mode: "off" } });
      const { user: bUser } = await createUser(b, Role.Employee);
      const { minute } = localDateAndMinute(new Date(), "Asia/Kolkata");
      await setCompany(a, { quietHoursEnabled: true, quietFrom: hhmm(minute - 60), quietTo: hhmm(minute + 60) });
      try {
        const own = await raise(a, { type: "NT-02", recipients: [user.id], data: { requesterName: "Meera", requestType: "leave", thresholdPercent: 90 } });
        const other = await raise(b, { type: "NT-02", recipients: [bUser.id], data: { requesterName: "Meera", requestType: "leave", thresholdPercent: 90 } });
        expect((await deliveryOf(own.created[0]!.notificationId)).heldUntil).toBeNull();
        expect((await deliveryOf(other.created[0]!.notificationId)).heldUntil).toBeNull();
      } finally {
        await setCompany(a, { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00" });
      }
    });
  });

  // ── Daily digest ───────────────────────────────────────────────────────────────────────────
  describe("NTF-003 daily digest", () => {
    // Send time 00:00 on A's clock: the tick is always due, and today's cutoff is midnight — notices are backdated
    // to before it, as if raised yesterday.
    beforeAll(async () => {
      await setCompany(a, { digestSendAt: "00:00" });
      await setCompany(b, { digestSendAt: "00:00" });
    });
    afterAll(async () => {
      await setCompany(a, { digestSendAt: "08:30" });
      await setCompany(b, { digestSendAt: "08:30" });
    });

    const digestUser = async (tenant: TestTenant) => {
      const { user } = await createUser(tenant, Role.Employee);
      const res = await createClient(server.baseUrl, tokenFor(user)).patch(PREFERENCES, { digest: { enabled: true } });
      expect(res.status).toBe(200);
      return user;
    };

    it("test 3: three low notices → one digest at the set time listing three links; reruns and a racing worker send nothing twice", async () => {
      const user = await digestUser(a);
      for (const n of [1, 2, 3]) await raise(a, { type: "NT-12", recipients: [user.id], data: DOC(n), link: `/core-hr/employees/e${n}?tab=documents` });

      const pending = await ownerPrisma.notificationDelivery.findMany({ where: { notification: { userId: user.id } } });
      expect(pending).toHaveLength(3);
      expect(pending.every((row) => row.digestPending && row.digestId === null && row.status === "queued")).toBe(true);
      // No email job of their own.
      expect(await ownerPrisma.job.count({ where: { tenantId: a.id, type: EMAIL_JOB_TYPE, OR: pending.map((row) => ({ payload: { equals: { deliveryId: row.id } } })) } })).toBe(0);

      await backdate(user.id, 1);
      // Two ticks at once (two workers), then a third: one digest, one send job.
      const [first, second] = await Promise.all([inTenant(a.id, () => runDigestTick()), inTenant(a.id, () => runDigestTick())]);
      const third = await inTenant(a.id, () => runDigestTick());
      expect(first.created + second.created).toBe(1);
      expect(third.created).toBe(0);

      const digests = await ownerPrisma.notificationDigest.findMany({ where: { userId: user.id } });
      expect(digests).toHaveLength(1);
      expect(digests[0]).toMatchObject({ itemCount: 3, status: "queued", tenantId: a.id });
      expect(await ownerPrisma.notificationDelivery.count({ where: { digestId: digests[0]!.id } })).toBe(3);
      expect(await ownerPrisma.job.count({ where: { tenantId: a.id, type: DIGEST_EMAIL_JOB_TYPE, payload: { equals: { digestId: digests[0]!.id } } } })).toBe(1);

      // Sending it, twice (a retry after success): one email, three links, every delivery sent.
      const provider = captureProvider();
      expect(await inTenant(a.id, () => deliverDigest(digests[0]!.id, { attempt: 1, maxAttempts: 5 }, provider))).toBe("sent");
      expect(await inTenant(a.id, () => deliverDigest(digests[0]!.id, { attempt: 2, maxAttempts: 5 }, provider))).toBe("skipped");
      expect(provider.sent).toHaveLength(1);
      expect(provider.sent[0]!.to).toBe(user.email);
      expect(provider.sent[0]!.subject).toBe("Your daily summary: 3 notices");
      for (const n of [1, 2, 3]) expect(provider.sent[0]!.text).toContain(`/core-hr/employees/e${n}?tab=documents`);
      expect(provider.sent[0]!.text).toContain("Visa 1 expires on 28 Dec 2026");

      expect(await ownerPrisma.notificationDigest.findUniqueOrThrow({ where: { id: digests[0]!.id } })).toMatchObject({ status: "sent", attempts: 1 });
      expect(await ownerPrisma.notificationDelivery.count({ where: { digestId: digests[0]!.id, status: "sent" } })).toBe(3);

      // The delivery log shows them as digested and sent.
      const log = await adminClient.get<DeliveryListBody>(`${DELIVERIES}?status=sent`);
      expect(log.body.items.filter((item) => pending.some((row) => row.id === item.id)).every((item) => item.inDigest)).toBe(true);
    });

    it("zero notices → no digest row, no job, no email", async () => {
      const user = await digestUser(a);
      await inTenant(a.id, () => runDigestTick());
      expect(await ownerPrisma.notificationDigest.count({ where: { userId: user.id } })).toBe(0);
    });

    it("a notice raised after today's send time waits for tomorrow's digest; a missed day is carried forward", async () => {
      const user = await digestUser(a);
      await raise(a, { type: "NT-12", recipients: [user.id], data: DOC(7) });
      // Raised "now", after today's 00:00 send time: not in today's digest.
      await inTenant(a.id, () => runDigestTick());
      expect(await ownerPrisma.notificationDigest.count({ where: { userId: user.id } })).toBe(0);

      // Three days old (the digest never ran since): picked up by the next run.
      await backdate(user.id, 3);
      const result = await inTenant(a.id, () => runDigestTick());
      expect(result.created).toBeGreaterThanOrEqual(1);
      expect(await ownerPrisma.notificationDigest.findFirstOrThrow({ where: { userId: user.id } })).toMatchObject({ itemCount: 1 });
    });

    it("test 4: with the digest on, NT-01 is still emailed at once and a mandatory notice is never digested", async () => {
      const user = await digestUser(a);
      const nt01 = await raise(a, { type: "NT-01", recipients: [user.id], data: { requesterName: "Meera", requestType: "leave" } });
      const nt06 = await raise(a, { type: "NT-06", recipients: [user.id], data: { changeSummary: "You were given a role." } });
      for (const result of [nt01, nt06]) {
        const delivery = await deliveryOf(result.created[0]!.notificationId);
        expect(delivery).toMatchObject({ digestPending: false, heldUntil: null });
        expect(await ownerPrisma.job.count({ where: { type: EMAIL_JOB_TYPE, payload: { equals: { deliveryId: delivery.id } } } })).toBe(1);
      }
    });

    it("a user who turned an email type off gets nothing to digest for it; the in-app notice still appears", async () => {
      const user = await digestUser(a);
      await createClient(server.baseUrl, tokenFor(user)).patch(PREFERENCES, { changes: [{ type: "NT-12", email: false }] });
      const result = await raise(a, { type: "NT-12", recipients: [user.id], data: DOC(9) });
      expect(result.created[0]!.emailDeliveryId).toBeNull();
      expect((await ownerPrisma.notification.findUniqueOrThrow({ where: { id: result.created[0]!.notificationId } })).inApp).toBe(true);
    });

    it("tenant isolation: A's tick never collects B's deliveries, and B's digest id from A's context is not found", async () => {
      const aUser = await digestUser(a);
      const bUser = await digestUser(b);
      await raise(a, { type: "NT-12", recipients: [aUser.id], data: DOC(4) });
      await raise(b, { type: "NT-12", recipients: [bUser.id], data: DOC(5) });
      await backdate(aUser.id, 2);
      await backdate(bUser.id, 2);

      await inTenant(a.id, () => runDigestTick());
      expect(await ownerPrisma.notificationDigest.count({ where: { userId: aUser.id } })).toBe(1);
      expect(await ownerPrisma.notificationDigest.count({ where: { userId: bUser.id } })).toBe(0);
      expect(await ownerPrisma.notificationDelivery.count({ where: { notification: { userId: bUser.id }, digestId: null } })).toBe(1);

      await inTenant(b.id, () => runDigestTick());
      const bDigest = await ownerPrisma.notificationDigest.findFirstOrThrow({ where: { userId: bUser.id } });
      expect(bDigest.tenantId).toBe(b.id);

      const provider = captureProvider();
      expect(await inTenant(a.id, () => deliverDigest(bDigest.id, { attempt: 1, maxAttempts: 5 }, provider))).toBe("skipped");
      expect(provider.sent).toHaveLength(0);
      expect((await ownerPrisma.notificationDigest.findUniqueOrThrow({ where: { id: bDigest.id } })).status).toBe("queued");
    });

    it("uses the company's digest template override, and the user's quiet hours delay the send (Q5)", async () => {
      const user = await digestUser(a);
      const { minute } = localDateAndMinute(new Date(), "Asia/Kolkata");
      await createClient(server.baseUrl, tokenFor(user)).patch(PREFERENCES, { quietHours: { mode: "custom", from: hhmm(minute - 30), to: hhmm(minute + 90) } });
      const saved = await put(adminClient, `${TEMPLATES}/DIGEST/email`, { subject: "Acme summary: {{itemCount}}", body: "Up to {{digestDate}}:\n{{itemList}}" });
      expect(saved.status).toBe(200);
      try {
        await raise(a, { type: "NT-12", recipients: [user.id], data: DOC(6) });
        await backdate(user.id, 1);
        await inTenant(a.id, () => runDigestTick());
        const digest = await ownerPrisma.notificationDigest.findFirstOrThrow({ where: { userId: user.id } });
        expect(digest.sendAfter.getTime()).toBeGreaterThan(Date.now() + 80 * 60_000);

        const provider = captureProvider();
        await inTenant(a.id, () => deliverDigest(digest.id, { attempt: 1, maxAttempts: 5 }, provider));
        expect(provider.sent[0]!.subject).toBe("Acme summary: 1");
      } finally {
        await adminClient.delete(`${TEMPLATES}/DIGEST/email`);
      }
    });
  });

  // ── Template editor ────────────────────────────────────────────────────────────────────────
  describe("NTF-001 template editor (Settings → Notifications → Templates)", () => {
    it("lists every type with its category, priority, channels, variables and sample data — and the digest", async () => {
      const res = await adminClient.get<{ items: TemplateItem[] }>(TEMPLATES);
      expect(res.status).toBe(200);
      expect(res.body.items.find((item) => item.type === "NT-12" && item.channel === "email")).toMatchObject({ category: "general", deliveryPriority: "low" });
      expect(res.body.items.find((item) => item.type === "NT-05")).toMatchObject({ deliveryPriority: "urgent", category: "security" });
      expect(res.body.items.find((item) => item.type === "DIGEST")).toMatchObject({ channel: "email", sampleData: expect.objectContaining({ itemCount: "3" }) });
    });

    it("test 5: an unknown variable and a sensitive one are refused naming them; markup is refused; nothing is stored", async () => {
      const unknown = await put<ErrorBody>(adminClient, `${TEMPLATES}/NT-04/email`, { subject: "Hi {{employeeName}}", body: "Body" });
      expect(unknown.status).toBe(400);
      expect(unknown.body.error).toMatchObject({ field: "subject" });
      expect(unknown.body.error.message).toContain("{{employeeName}} is not available for NT-04");

      const sensitive = await put<ErrorBody>(adminClient, `${TEMPLATES}/NT-04/email`, { subject: "Ok", body: "Your {{salaryAmount}} and {{bankAccount}}" });
      expect(sensitive.status).toBe(400);
      expect(sensitive.body.error.message).toContain("{{salaryAmount}}");

      const markup = await put<ErrorBody>(adminClient, `${TEMPLATES}/NT-04/email`, { subject: "Ok", body: "<script>alert(1)</script>" });
      expect(markup.status).toBe(400);
      expect(markup.body.error.message).toMatch(/plain text/);

      expect(await ownerPrisma.notificationTemplateOverride.count({ where: { tenantId: a.id, type: "NT-04" } })).toBe(0);
    });

    it("test 5: a valid edit is saved, used for the next notice, audited; reset restores the default and is audited", async () => {
      const before = (await auditRows(a, "notification_template.update")).length;
      const saved = await put<{ item: TemplateItem }>(adminClient, `${TEMPLATES}/NT-04/in_app`, {
        subject: "Your leave request has been {{decision}}",
        body: "Hello, {{decidedBy}} {{decision}} your {{requestType}} request.\n\nRegards,\nHR Team",
      });
      expect(saved.status).toBe(200);
      expect(saved.body.item).toMatchObject({ isOverridden: true, deliveryPriority: "normal" });
      expect(await auditRows(a, "notification_template.update")).toHaveLength(before + 1);

      const { user } = await createUser(a, Role.Employee);
      const raised = await raise(a, { type: "NT-04", recipients: [user.id], data: { requestType: "leave", decision: "approved", decidedBy: "Priya" } });
      expect((await ownerPrisma.notification.findUniqueOrThrow({ where: { id: raised.created[0]!.notificationId } })).title).toBe("Your leave request has been approved");

      const resetBefore = (await auditRows(a, "notification_template.reset")).length;
      const reset = await adminClient.delete<{ item: TemplateItem }>(`${TEMPLATES}/NT-04/in_app`);
      expect(reset.body.item).toMatchObject({ isOverridden: false, subject: "Your {{requestType}} request was {{decision}}" });
      expect(await auditRows(a, "notification_template.reset")).toHaveLength(resetBefore + 1);
    });

    it("test 8: a user without settings:manage gets 403 on list, save and reset", async () => {
      expect((await employeeClient.get(TEMPLATES)).status).toBe(403);
      expect((await put(employeeClient, `${TEMPLATES}/NT-04/email`, { subject: "x", body: "y" })).status).toBe(403);
      expect((await employeeClient.delete(`${TEMPLATES}/NT-04/email`)).status).toBe(403);
    });

    it("test 8: another company's override is never visible to, and never changed by, this one", async () => {
      await put(bAdminClient, `${TEMPLATES}/NT-02/email`, { subject: "B only {{requestType}}", body: "B text" });
      const aList = await adminClient.get<{ items: TemplateItem[] }>(TEMPLATES);
      expect(aList.body.items.find((item) => item.type === "NT-02" && item.channel === "email")).toMatchObject({ isOverridden: false });

      await adminClient.delete(`${TEMPLATES}/NT-02/email`);
      expect(await ownerPrisma.notificationTemplateOverride.count({ where: { tenantId: b.id, type: "NT-02" } })).toBe(1);
      // An unknown type answers 404 the same way for every tenant.
      expect((await put(adminClient, `${TEMPLATES}/NT-99/email`, { subject: "x", body: "y" })).status).toBe(404);
      await bAdminClient.delete(`${TEMPLATES}/NT-02/email`);
    });
  });
});
