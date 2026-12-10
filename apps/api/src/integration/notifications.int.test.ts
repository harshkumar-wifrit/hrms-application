// Spec 30 — notifications v1 (NTF-001, NTF-002, NTF-005; NT-01 … NT-06, NT-24) against real Postgres: the
// transactional `notify()`, preferences and the mandatory categories, the email job and its failure path, the
// delivery log, tenant template overrides, and that a user only ever reads their own notifications.
// The email provider is the test's own (injected into `deliverEmail`); the queue itself is covered by jobs.int.test.ts.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { deliverEmail } from "../modules/notifications/email-job.js";
import { getEmailProvider, PermanentEmailError, type EmailMessage, type EmailProvider } from "../lib/notify/email-provider.js";
import { EMAIL_JOB_TYPE, notify, NotifyError } from "../lib/notify/notify.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { createJobRunner } from "../jobs/runner.js";
import {
  cleanupCreated,
  createEmployeeTree,
  createPlatformAdmin,
  createTenant,
  createUser,
  tokenFor,
  type EmployeeTree,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const NOTIFICATIONS = "/api/notifications";
const SETTINGS = "/api/settings";
const rand = (): string => randomBytes(4).toString("hex");

type ListBody = { items: { id: string; type: string; category: string; title: string; body: string; link: string | null; readAt: string | null }[]; nextCursor: string | null };
type PreferencesBody = { items: { type: string; mandatory: boolean; inApp: boolean; email: boolean }[]; mandatoryReason: string };
type DeliveryBody = { item: { id: string; status: string; attempts: number; lastError: string | null } };
type DeliveryListBody = { items: { id: string; status: string; attempts: number; lastError: string | null; recipient: { email: string }; notification: { type: string } }[]; total: number };
type TemplateBody = { item: { subject: string; body: string; isOverridden: boolean } };

/** A provider that records what it was asked to send and fails on demand. */
const captureProvider = (behaviour: () => Error | null = () => null): EmailProvider & { sent: EmailMessage[] } => {
  const sent: EmailMessage[] = [];
  return {
    name: "capture",
    sent,
    send: async (message) => {
      const failure = behaviour();
      if (failure) throw failure;
      sent.push(message);
      return { providerMessageId: `capture-${sent.length}` };
    },
  };
};

describe("NTF notifications", () => {
  let server: TestServer;
  let a: TestTenant;
  let b: TestTenant;
  let tree: EmployeeTree;
  let admin: TestUser;
  let hr: TestUser;
  let asha: TestUser;
  let ravi: TestUser;
  let managerUser: TestUser;
  let bAdmin: TestUser;
  let adminClient: ApiClient;
  let hrClient: ApiClient;
  let ashaClient: ApiClient;
  let raviClient: ApiClient;
  let platformClient: ApiClient;

  const clientFor = (user: TestUser): ApiClient => createClient(server.baseUrl, tokenFor(user));

  /**
   * Raises a notification inside tenant `tenant`'s own transaction, as production code does. The test database
   * parks every email job it receives (global-setup.ts), so no other file's worker can claim it: these tests drive
   * `deliverEmail` themselves with a provider of their own, and one test un-parks its job to run the real queue.
   */
  const raise = (tenant: TestTenant, params: Omit<Parameters<typeof notify>[1], "tenantId">) =>
    inTenant(tenant.id, () => tenantTransaction((tx) => notify(tx, { tenantId: tenant.id, ...params })));

  const decision = (overrides: Record<string, string> = {}) => ({
    requestType: "leave",
    decision: "rejected",
    decidedBy: "Priya",
    reason: "Overlaps the audit",
    ...overrides,
  });

  const notificationsOf = (userId: string) => ownerPrisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  const jobsFor = (tenant: TestTenant) => ownerPrisma.job.findMany({ where: { tenantId: tenant.id, type: EMAIL_JOB_TYPE } });

  const deliverNow = (tenant: TestTenant, deliveryId: string, attempt: number, provider: EmailProvider) =>
    inTenant(tenant.id, () => deliverEmail(deliveryId, { attempt, maxAttempts: 5 }, provider));

  beforeAll(async () => {
    server = await startTestServer();
    a = await createTenant();
    b = await createTenant();
    tree = await createEmployeeTree(a);
    ({ user: admin } = await createUser(a, Role.TenantAdmin));
    ({ user: hr } = await createUser(a, Role.Hr));
    ({ user: asha } = await createUser(a, Role.Employee));
    ({ user: ravi } = await createUser(a, Role.Employee));
    ({ user: managerUser } = await createUser(a, Role.Manager, { employee: tree.manager }));
    ({ user: bAdmin } = await createUser(b, Role.TenantAdmin));
    adminClient = clientFor(admin);
    hrClient = clientFor(hr);
    ashaClient = clientFor(asha);
    raviClient = clientFor(ravi);
    platformClient = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── 1 ── atomicity ────────────────────────────────────────────────────────────────────────────
  describe("NTF-001 notify() runs inside the caller's transaction", () => {
    it("a rolled-back transaction leaves no notification, no delivery and no job", async () => {
      const before = (await jobsFor(a)).length;

      await expect(
        inTenant(a.id, () =>
          tenantTransaction(async (tx) => {
            await notify(tx, { tenantId: a.id, type: "NT-04", recipients: [asha.id], data: decision() });
            throw new Error("the change failed after notifying");
          }),
        ),
      ).rejects.toThrow("the change failed");

      expect(await notificationsOf(asha.id)).toEqual([]);
      expect(await ownerPrisma.notificationDelivery.count({ where: { notification: { userId: asha.id } } })).toBe(0);
      expect((await jobsFor(a)).length).toBe(before);
    });

    it("a committed one leaves the in-app row, one queued email delivery and one job that points at it", async () => {
      const before = (await jobsFor(a)).length;
      const result = await raise(a, { type: "NT-04", recipients: [ravi.id], data: decision(), link: "/ess" });

      const rows = await notificationsOf(ravi.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ type: "NT-04", category: "approval", title: "Your leave request was rejected", link: "/ess", inApp: true, readAt: null });

      const delivery = await ownerPrisma.notificationDelivery.findFirstOrThrow({ where: { notificationId: rows[0]!.id } });
      expect(delivery).toMatchObject({ status: "queued", channel: "email", attempts: 0 });
      expect(result.created[0]).toMatchObject({ userId: ravi.id, emailDeliveryId: delivery.id });

      const jobs = await jobsFor(a);
      expect(jobs).toHaveLength(before + 1);
      expect(jobs.find((job) => (job.payload as { deliveryId?: string }).deliveryId === delivery.id)).toBeDefined();
    });

    it("refuses what no caller may do: a salary variable, a link outside the app, another tenant's context", async () => {
      await expect(raise(a, { type: "NT-04", recipients: [asha.id], data: { ...decision(), salary: "90,000" } })).rejects.toThrow(NotifyError);
      await expect(raise(a, { type: "NT-04", recipients: [asha.id], data: decision(), link: "https://evil.example/x" })).rejects.toThrow(/path inside the app/);
      await expect(
        inTenant(a.id, () => tenantTransaction((tx) => notify(tx, { tenantId: b.id, type: "NT-04", recipients: [bAdmin.id], data: decision() }))),
      ).rejects.toThrow(/inside its own tenant/);
      expect(await notificationsOf(bAdmin.id)).toEqual([]);
    });

    it("another tenant's user or a disabled user among the recipients is skipped, not told", async () => {
      const { user: gone } = await createUser(a, Role.Employee, { status: "disabled" });

      const result = await raise(a, { type: "NT-04", recipients: [bAdmin.id, gone.id], data: decision() });

      expect(result.created).toEqual([]);
      expect(result.skipped.map((entry) => entry.reason)).toEqual(["unknown_recipient", "unknown_recipient"]);
      expect(await notificationsOf(bAdmin.id)).toEqual([]);
      expect(await notificationsOf(gone.id)).toEqual([]);
    });
  });

  // ── scope ─────────────────────────────────────────────────────────────────────────────────────
  describe("a recipient must be allowed to see what the notice is about", () => {
    it("a manager is told about a report's request, and is not told about someone outside their team", async () => {
      const own = await raise(a, {
        type: "NT-01",
        recipients: [managerUser.id],
        data: { requesterName: "Direct", requestType: "leave" },
        visibility: { permission: "approval:act", employeeId: tree.direct.id },
      });
      const stranger = await raise(a, {
        type: "NT-01",
        recipients: [managerUser.id],
        data: { requesterName: "Outsider", requestType: "leave" },
        visibility: { permission: "approval:act", employeeId: tree.outsider.id },
      });

      expect(own.created).toHaveLength(1);
      expect(stranger.created).toEqual([]);
      expect(stranger.skipped).toEqual([{ userId: managerUser.id, reason: "no_access" }]);
    });

    it("an admin with `all` is told about anyone; a user with no approval grant at all is not", async () => {
      const result = await raise(a, {
        type: "NT-01",
        recipients: [admin.id, asha.id],
        data: { requesterName: "Outsider", requestType: "leave" },
        visibility: { permission: "approval:act", employeeId: tree.outsider.id },
      });

      expect(result.created.map((entry) => entry.userId)).toEqual([admin.id]);
      expect(result.skipped).toEqual([{ userId: asha.id, reason: "no_access" }]);
    });
  });

  // ── 2 & 3 ── preferences ──────────────────────────────────────────────────────────────────────
  describe("NTF-002 preferences", () => {
    it("lists every type with the effective choice, the mandatory ones locked on", async () => {
      const body = (await ashaClient.get<PreferencesBody>(`${NOTIFICATIONS}/preferences`)).body;

      expect(body.items.map((item) => item.type)).toEqual(["NT-07", "NT-09", "NT-08", "ATTENDANCE-AUTO-CLOCK-OUT", "ATTENDANCE-AUTO-CLOCK-OUT-SELF", "NT-21", "NT-21-WITHDRAWN", "NT-01", "NT-02", "NT-03", "NT-04", "NT-05", "NT-06", "NT-12", "NT-24", "NT-19", "NT-19-DUE", "NT-19-OVERDUE", "NT-19-RETURNED", "NT-19-RESCHEDULED", "HOLIDAY-PICK-REVOKED", "USER-PERMISSION-CHANGED", "OWNER-ACTIVITY", "OWNER-SECURITY-ACTIVITY"]);
      expect(body.items.find((item) => item.type === "NT-01")).toMatchObject({ mandatory: false, inApp: true, email: true });
      expect(body.items.find((item) => item.type === "NT-06")).toMatchObject({ mandatory: true, inApp: true, email: true });
      expect(body.mandatoryReason).toMatch(/cannot be switched off/);
    });

    it("AC: with email disabled for a type, the in-app item still appears and no email job is created", async () => {
      const saved = await raviClient.patch<PreferencesBody>(`${NOTIFICATIONS}/preferences`, { changes: [{ type: "NT-01", email: false }] });
      expect(saved.status).toBe(200);
      expect(saved.body.items.find((item) => item.type === "NT-01")).toMatchObject({ inApp: true, email: false });

      const jobsBefore = (await jobsFor(a)).length;
      const result = await raise(a, { type: "NT-01", recipients: [ravi.id], data: { requesterName: "Meera", requestType: "leave" } });

      expect(result.created).toEqual([{ notificationId: expect.any(String), userId: ravi.id, emailDeliveryId: null }]);
      const inbox = (await raviClient.get<ListBody>(`${NOTIFICATIONS}?category=approval`)).body.items;
      expect(inbox.some((item) => item.id === result.created[0]!.notificationId)).toBe(true);
      expect((await jobsFor(a)).length).toBe(jobsBefore);
      expect(await ownerPrisma.notificationDelivery.count({ where: { notificationId: result.created[0]!.notificationId } })).toBe(0);
    });

    it("preferences are per user: another user's choice is untouched", async () => {
      const body = (await ashaClient.get<PreferencesBody>(`${NOTIFICATIONS}/preferences`)).body;
      expect(body.items.find((item) => item.type === "NT-01")).toMatchObject({ email: true });
    });

    it("switching a whole category off and then one type back on: the type wins", async () => {
      await ashaClient.patch(`${NOTIFICATIONS}/preferences`, { changes: [{ category: "approval", email: false, inApp: false }] });
      await ashaClient.patch(`${NOTIFICATIONS}/preferences`, { changes: [{ type: "NT-04", inApp: true }] });

      const items = (await ashaClient.get<PreferencesBody>(`${NOTIFICATIONS}/preferences`)).body.items;
      expect(items.find((item) => item.type === "NT-01")).toMatchObject({ inApp: false, email: false });
      expect(items.find((item) => item.type === "NT-04")).toMatchObject({ inApp: true, email: true });

      await ashaClient.patch(`${NOTIFICATIONS}/preferences`, { changes: [{ category: "approval", email: true, inApp: true }] });
    });

    it.each([
      ["a mandatory type's email", { type: "NT-06", email: false }],
      ["a mandatory type's in-app", { type: "NT-06", inApp: false }],
      ["the security category", { category: "security", inApp: false }],
      ["the payroll category", { category: "payroll", email: false }],
      ["the policy category", { category: "policy", email: false }],
    ])("AC: switching off %s is a 400 that saves nothing, and the refusal is audited", async (_label, change) => {
      const before = await ownerPrisma.notificationPreference.count({ where: { userId: asha.id } });
      const auditBefore = await ownerPrisma.auditLog.count({ where: { tenantId: a.id, action: "notification_preference.refused", actorUserId: asha.id } });

      const response = await ashaClient.patch<ErrorBody>(`${NOTIFICATIONS}/preferences`, { changes: [change] });

      expect(response.status).toBe(400);
      expect(response.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "changes" });
      expect(response.body.error.message).toMatch(/cannot be switched off/);
      expect(await ownerPrisma.notificationPreference.count({ where: { userId: asha.id } })).toBe(before);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: a.id, action: "notification_preference.refused", actorUserId: asha.id } })).toBe(auditBefore + 1);
    });

    it("a mandatory notice is delivered whatever is stored — even a row written behind the API's back", async () => {
      await ownerPrisma.notificationPreference.create({ data: { tenantId: a.id, userId: asha.id, type: "NT-06", inApp: false, email: false } });

      const result = await raise(a, { type: "NT-06", recipients: [asha.id], data: { changeSummary: "The role X was assigned to you." } });

      expect(result.created).toHaveLength(1);
      expect(result.created[0]!.emailDeliveryId).toEqual(expect.any(String));
      const row = await ownerPrisma.notification.findUniqueOrThrow({ where: { id: result.created[0]!.notificationId } });
      expect(row).toMatchObject({ inApp: true, category: "security" });
    });

    it("rejects malformed changes: unknown type, both a type and a category, nothing chosen, a channel the type lacks", async () => {
      for (const change of [{ type: "NT-99", email: false }, { type: "NT-01", category: "approval", email: false }, { type: "NT-01" }, { type: "NT-05", inApp: false }]) {
        const response = await ashaClient.patch<ErrorBody>(`${NOTIFICATIONS}/preferences`, { changes: [change] });
        expect(response.status, JSON.stringify(change)).toBe(400);
      }
      expect((await ashaClient.patch(`${NOTIFICATIONS}/preferences`, { changes: [] })).status).toBe(400);
    });

    it("an email-only type (NT-05) is delivered by email and is not in the inbox", async () => {
      const result = await raise(a, { type: "NT-05", recipients: [asha.id], data: { userName: "Asha", event: "Your account was created", expiresIn: "60 minutes" } });

      expect(result.created[0]!.emailDeliveryId).toEqual(expect.any(String));
      const inbox = (await ashaClient.get<ListBody>(NOTIFICATIONS)).body.items;
      expect(inbox.some((item) => item.type === "NT-05")).toBe(false);
    });
  });

  // ── 6 & 7 ── inbox ───────────────────────────────────────────────────────────────────────────
  describe("the inbox is the caller's own", () => {
    let mine: string;
    let theirs: string;

    beforeAll(async () => {
      const first = await raise(a, { type: "NT-04", recipients: [asha.id], data: decision({ decision: "approved", reason: "" }) });
      const second = await raise(a, { type: "NT-04", recipients: [ravi.id], data: decision() });
      mine = first.created[0]!.notificationId;
      theirs = second.created[0]!.notificationId;
    });

    it("lists only the caller's notifications, newest first, never including someone else's", async () => {
      const ashaItems = (await ashaClient.get<ListBody>(NOTIFICATIONS)).body.items;
      const raviItems = (await raviClient.get<ListBody>(NOTIFICATIONS)).body.items;

      expect(ashaItems.map((item) => item.id)).toContain(mine);
      expect(ashaItems.map((item) => item.id)).not.toContain(theirs);
      expect(raviItems.map((item) => item.id)).toContain(theirs);
      expect(raviItems.map((item) => item.id)).not.toContain(mine);
      const times = ashaItems.map((item) => item.id);
      expect(new Set(times).size).toBe(times.length);
    });

    it("another user's notification id, another tenant's, and a made-up one are all the same 404", async () => {
      const foreign = await ownerPrisma.notification.create({
        data: { tenantId: b.id, userId: bAdmin.id, type: "NT-04", category: "approval", title: "B's notice", body: "b" },
      });

      for (const id of [theirs, foreign.id, "does-not-exist"]) {
        const response = await ashaClient.post<ErrorBody>(`${NOTIFICATIONS}/${id}/read`);
        expect(response.status, id).toBe(404);
        expect(response.body.error.code).toBe("NOT_FOUND");
      }
      expect((await ownerPrisma.notification.findUniqueOrThrow({ where: { id: theirs } })).readAt).toBeNull();
      expect((await ownerPrisma.notification.findUniqueOrThrow({ where: { id: foreign.id } })).readAt).toBeNull();
    });

    it("the unread count follows mark-read and read-all", async () => {
      const { user: reader } = await createUser(a, Role.Employee);
      const readerClient = clientFor(reader);
      const ids: string[] = [];
      for (let index = 0; index < 4; index += 1) {
        const result = await raise(a, { type: "NT-04", recipients: [reader.id], data: decision({ requestType: `leave ${index}` }) });
        ids.push(result.created[0]!.notificationId);
      }

      const count = async () => (await readerClient.get<{ count: number }>(`${NOTIFICATIONS}/unread-count`)).body.count;
      expect(await count()).toBe(4);

      const read = await readerClient.post<{ item: { readAt: string } }>(`${NOTIFICATIONS}/${ids[0]}/read`);
      expect(read.status).toBe(200);
      expect(read.body.item.readAt).toEqual(expect.any(String));
      expect(await count()).toBe(3);

      // Reading again keeps the first time and changes no count.
      const again = await readerClient.post<{ item: { readAt: string } }>(`${NOTIFICATIONS}/${ids[0]}/read`);
      expect(again.body.item.readAt).toBe(read.body.item.readAt);
      expect(await count()).toBe(3);

      const all = await readerClient.post<{ updated: number }>(`${NOTIFICATIONS}/read-all`);
      expect(all.body.updated).toBe(3);
      expect(await count()).toBe(0);
      expect((await readerClient.post<{ updated: number }>(`${NOTIFICATIONS}/read-all`)).body.updated).toBe(0);

      expect((await readerClient.get<ListBody>(`${NOTIFICATIONS}?unread=true`)).body.items).toEqual([]);
      expect((await readerClient.get<ListBody>(`${NOTIFICATIONS}?unread=false`)).body.items).toHaveLength(4);
    });

    it("read-all touches only the caller's notifications", async () => {
      const before = (await raviClient.get<{ count: number }>(`${NOTIFICATIONS}/unread-count`)).body.count;
      await ashaClient.post(`${NOTIFICATIONS}/read-all`);
      expect((await raviClient.get<{ count: number }>(`${NOTIFICATIONS}/unread-count`)).body.count).toBe(before);
    });

    it("pages with a cursor: every notification exactly once, newest first", async () => {
      const { user: pager } = await createUser(a, Role.Employee);
      const pagerClient = clientFor(pager);
      // One transaction, so most rows share a timestamp: the id tie-break is what keeps the pages exact.
      await inTenant(a.id, () => tenantTransaction(async (tx) => {
        for (let index = 0; index < 7; index += 1) await notify(tx, { tenantId: a.id, type: "NT-04", recipients: [pager.id], data: decision({ requestType: `leave ${index}` }) });
      }));

      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const response: { body: ListBody } = await pagerClient.get<ListBody>(`${NOTIFICATIONS}?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        seen.push(...response.body.items.map((item) => item.id));
        cursor = response.body.nextCursor;
        if (!cursor) break;
      }

      expect(seen).toHaveLength(7);
      expect(new Set(seen).size).toBe(7);
      const stored = await ownerPrisma.notification.findMany({ where: { userId: pager.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      expect(seen).toEqual(stored.map((row) => row.id));
    });

    it("a malformed cursor is a 400, not a crash", async () => {
      const response = await ashaClient.get<ErrorBody>(`${NOTIFICATIONS}?cursor=garbage`);
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("cursor");
    });

    it("a platform admin has no inbox (403), and anonymous is 401", async () => {
      expect((await platformClient.get(NOTIFICATIONS)).status).toBe(403);
      expect((await createClient(server.baseUrl).get(NOTIFICATIONS)).status).toBe(401);
    });

    it("a disabled user's old token stops working at once", async () => {
      const { user: leaver } = await createUser(a, Role.Employee);
      const leaverClient = clientFor(leaver);
      expect((await leaverClient.get(NOTIFICATIONS)).status).toBe(200);

      await ownerPrisma.user.update({ where: { id: leaver.id }, data: { status: "disabled" } });

      expect((await leaverClient.get(NOTIFICATIONS)).status).toBe(401);
    });
  });

  // ── 5 ── the email job ───────────────────────────────────────────────────────────────────────
  describe("NTF-005 the email job and the delivery log", () => {
    it("sends the email with a portal link and no salary figure, then records the provider id", async () => {
      const result = await raise(a, { type: "NT-04", recipients: [asha.id], data: decision(), link: "/ess" });
      const provider = captureProvider();

      expect(await deliverNow(a, result.created[0]!.emailDeliveryId!, 1, provider)).toBe("sent");

      expect(provider.sent).toHaveLength(1);
      expect(provider.sent[0]).toMatchObject({ to: asha.email, subject: "Your leave request was rejected" });
      expect(provider.sent[0]!.text).toContain("Reason: Overlaps the audit");
      expect(provider.sent[0]!.text).toMatch(/Open in the portal: https?:\/\/[^\s]+\/ess$/);
      const delivery = await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: result.created[0]!.emailDeliveryId! } });
      expect(delivery).toMatchObject({ status: "sent", attempts: 1, providerMessageId: "capture-1", lastError: null });
      expect(delivery.sentAt).toBeInstanceOf(Date);
    });

    it("running the same delivery again sends nothing more (a retry or a revived worker)", async () => {
      const result = await raise(a, { type: "NT-04", recipients: [asha.id], data: decision() });
      const id = result.created[0]!.emailDeliveryId!;
      const provider = captureProvider();

      await deliverNow(a, id, 1, provider);
      expect(await deliverNow(a, id, 2, provider)).toBe("skipped");

      expect(provider.sent).toHaveLength(1);
    });

    it("AC: the provider failing five times marks the delivery failed, keeps the in-app notice, and raises NT-24 to the admins; retry from the log then works", async () => {
      const result = await raise(a, { type: "NT-04", recipients: [asha.id], data: decision({ requestType: "expense" }), link: "/ess" });
      const deliveryId = result.created[0]!.emailDeliveryId!;
      const notificationId = result.created[0]!.notificationId;
      const failing = captureProvider(() => new Error("Connection refused by mail.example.com"));

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        await expect(deliverNow(a, deliveryId, attempt, failing)).rejects.toThrow("Connection refused");
        const midway = await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
        expect(midway).toMatchObject({ status: "queued", attempts: attempt, lastError: "Connection refused by mail.example.com" });
      }
      expect(await ownerPrisma.notification.count({ where: { type: "NT-24", tenantId: a.id } })).toBe(0);

      await expect(deliverNow(a, deliveryId, 5, failing)).rejects.toThrow("Connection refused");

      const failed = await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
      expect(failed).toMatchObject({ status: "failed", attempts: 5 });

      // The in-app notice is still there for the recipient.
      const inbox = (await ashaClient.get<ListBody>(NOTIFICATIONS)).body.items;
      expect(inbox.some((item) => item.id === notificationId)).toBe(true);

      // The admins (Super Admin holds settings:manage) are told, in-app and by email; HR Admin does not hold it and is not.
      const alerts = await ownerPrisma.notification.findMany({ where: { tenantId: a.id, type: "NT-24" } });
      expect(alerts.map((alert) => alert.userId)).toEqual([admin.id]);
      expect(alerts[0]).toMatchObject({ category: "general", link: "/settings?tab=delivery-log", title: "Email delivery failed", inApp: true });
      expect(alerts[0]!.body).toContain("Connection refused by mail.example.com");
      expect(await ownerPrisma.notificationDelivery.count({ where: { notificationId: alerts[0]!.id, channel: "email", status: "queued" } })).toBe(1);
      expect((await hrClient.get<ListBody>(NOTIFICATIONS)).body.items.some((item) => item.type === "NT-24")).toBe(false);

      // The failure is on the audit log, written by the job.
      const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { tenantId: a.id, action: "notification_delivery.failed", recordId: deliveryId } });
      expect(audit).toMatchObject({ actorUserId: "system", recordType: "NotificationDelivery" });

      // The log shows it, to the admin only.
      const log = await adminClient.get<DeliveryListBody>(`${SETTINGS}/notification-deliveries?status=failed`);
      expect(log.status).toBe(200);
      expect(log.body.items.find((item) => item.id === deliveryId)).toMatchObject({ status: "failed", attempts: 5, recipient: { email: asha.email }, notification: { type: "NT-04" } });
      expect((await hrClient.get(`${SETTINGS}/notification-deliveries`)).status).toBe(403);
      expect((await ashaClient.get(`${SETTINGS}/notification-deliveries`)).status).toBe(403);

      // Retry from the log: only the admin, only once, and it sends.
      expect((await hrClient.post(`${SETTINGS}/notification-deliveries/${deliveryId}/retry`)).status).toBe(403);
      const jobsBefore = (await jobsFor(a)).length;
      const retried = await adminClient.post<DeliveryBody>(`${SETTINGS}/notification-deliveries/${deliveryId}/retry`);
      expect(retried.status).toBe(200);
      expect(retried.body.item.status).toBe("queued");
      expect((await jobsFor(a)).length).toBe(jobsBefore + 1);
      expect((await adminClient.post<ErrorBody>(`${SETTINGS}/notification-deliveries/${deliveryId}/retry`)).status).toBe(409);

      const working = captureProvider();
      expect(await deliverNow(a, deliveryId, 1, working)).toBe("sent");
      expect(await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).toMatchObject({ status: "sent", lastError: null });
      expect((await adminClient.post<ErrorBody>(`${SETTINGS}/notification-deliveries/${deliveryId}/retry`)).status).toBe(409);

      const retryAudit = await ownerPrisma.auditLog.findFirst({ where: { tenantId: a.id, action: "notification_delivery.retry", recordId: deliveryId, actorUserId: admin.id } });
      expect(retryAudit).not.toBeNull();
    });

    it("a delivery that fails permanently (the address does not exist) is dead, is not retried, and the admins hear of it", async () => {
      const result = await raise(a, { type: "NT-04", recipients: [asha.id], data: decision() });
      const deliveryId = result.created[0]!.emailDeliveryId!;
      const alertsBefore = await ownerPrisma.notification.count({ where: { tenantId: a.id, type: "NT-24" } });

      expect(await deliverNow(a, deliveryId, 1, captureProvider(() => new PermanentEmailError("550 No such user")))).toBe("dead");

      expect(await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } })).toMatchObject({ status: "dead", lastError: "550 No such user" });
      expect(await ownerPrisma.notification.count({ where: { tenantId: a.id, type: "NT-24" } })).toBe(alertsBefore + 1);
      expect((await adminClient.post<ErrorBody>(`${SETTINGS}/notification-deliveries/${deliveryId}/retry`)).status).toBe(409);
    });

    it("a failed NT-24 email does not raise another NT-24", async () => {
      const alert = await raise(a, { type: "NT-24", recipients: [admin.id], data: { source: "Email delivery", errorSummary: "Connection refused" } });
      const alertDeliveryId = alert.created[0]!.emailDeliveryId!;
      const alertsBefore = await ownerPrisma.notification.count({ where: { tenantId: a.id, type: "NT-24" } });

      await expect(deliverNow(a, alertDeliveryId, 5, captureProvider(() => new Error("still down")))).rejects.toThrow("still down");

      expect(await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: alertDeliveryId } })).toMatchObject({ status: "failed" });
      expect(await ownerPrisma.notification.count({ where: { tenantId: a.id, type: "NT-24" } })).toBe(alertsBefore);
    });

    it("a delivery to a user who has since been disabled is dead, without sending", async () => {
      const { user: leaver } = await createUser(a, Role.Employee);
      const result = await raise(a, { type: "NT-04", recipients: [leaver.id], data: decision() });
      await ownerPrisma.user.update({ where: { id: leaver.id }, data: { status: "disabled" } });
      const provider = captureProvider();

      expect(await deliverNow(a, result.created[0]!.emailDeliveryId!, 1, provider)).toBe("dead");

      expect(provider.sent).toEqual([]);
    });

    it("another tenant's delivery id is a 404 from the log's retry, and the delivery is untouched", async () => {
      const foreign = await ownerPrisma.notification.create({ data: { tenantId: b.id, userId: bAdmin.id, type: "NT-04", category: "approval", title: "B", body: "b" } });
      const delivery = await ownerPrisma.notificationDelivery.create({ data: { tenantId: b.id, notificationId: foreign.id, channel: "email", status: "failed", attempts: 5 } });

      expect((await adminClient.post(`${SETTINGS}/notification-deliveries/${delivery.id}/retry`)).status).toBe(404);
      expect((await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: delivery.id } })).status).toBe("failed");
      // And B's deliveries are not in A's log.
      const log = await adminClient.get<DeliveryListBody>(`${SETTINGS}/notification-deliveries`);
      expect(log.body.items.some((item) => item.id === delivery.id)).toBe(false);
    });

    it("runs through the real queue: a worker picks the job up, sends it, and the delivery is sent", async () => {
      const result = await raise(a, { type: "NT-04", recipients: [asha.id], data: decision({ requestType: "queued leave" }) });
      const deliveryId = result.created[0]!.emailDeliveryId!;

      // Born parked in the test database; due now is what production does.
      const parked = await ownerPrisma.job.findFirstOrThrow({ where: { tenantId: a.id, type: EMAIL_JOB_TYPE, payload: { path: ["deliveryId"], equals: deliveryId } } });
      expect(parked.runAt.getUTCFullYear()).toBe(2100);
      await ownerPrisma.job.update({ where: { id: parked.id }, data: { runAt: new Date() } });
      // Only email jobs: a general runner here would also take other files' due jobs (e.g. jobs.int.test.ts's
      // AU-14 queue of 200) out of the shared test queue and dead-letter them for want of a handler.
      const runner = createJobRunner({ workerId: `itest-notifications-${rand()}`, concurrency: 4, types: [EMAIL_JOB_TYPE] });

      // Another test file's worker may claim the job first; either way the handler is the same one.
      for (let attempt = 0; attempt < 50; attempt += 1) {
        await runner.runOnce();
        const row = await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
        if (row.status === "sent") break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      const row = await ownerPrisma.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId } });
      expect(row).toMatchObject({ status: "sent", attempts: 1 });
      expect(row.providerMessageId).toMatch(/^log-/);
      expect(getEmailProvider().name).toBe("log");
    });
  });

  // ── 8 ── template overrides ──────────────────────────────────────────────────────────────────
  describe("NTF-001 tenant template overrides", () => {
    const url = (type: string, channel: string) => `${SETTINGS}/notification-templates/${type}/${channel}`;

    it("lists every default; saving an override changes the email, and removing it restores the default", async () => {
      const list = await adminClient.get<{ items: { type: string; channel: string; isOverridden: boolean; variables: string[] }[] }>(`${SETTINGS}/notification-templates`);
      expect(list.status).toBe(200);
      // 31 type × channel texts (spec 46 added five two-channel NT-19 types; spec 48 the two-channel HOLIDAY-PICK-REVOKED;
      // spec 78 the in-app-only USER-PERMISSION-CHANGED; OWN-1 the two-channel OWNER-ACTIVITY and OWNER-SECURITY-ACTIVITY), plus the
      // daily digest email (spec 45); specs 53-56 the in-app NT-07 and NT-08 and the two-channel NT-09; the automatic clock-out
      // the two-channel ATTENDANCE-AUTO-CLOCK-OUT and the in-app ATTENDANCE-AUTO-CLOCK-OUT-SELF.
      expect(list.body.items).toHaveLength(44);
      expect(list.body.items.every((item) => !item.isOverridden)).toBe(true);

      const saved = await adminClient.request<TemplateBody>("PUT", url("NT-03", "email"), {
        body: { subject: "Escalated: {{requestType}} for {{requesterName}}", body: "{{approverName}} missed the deadline.{{#approverName}} Please act.{{/approverName}}" },
      });
      expect(saved.status).toBe(200);
      expect(saved.body.item).toMatchObject({ isOverridden: true, subject: "Escalated: {{requestType}} for {{requesterName}}" });

      const result = await raise(a, { type: "NT-03", recipients: [admin.id], data: { requesterName: "Meera", requestType: "leave", approverName: "Ravi" } });
      const provider = captureProvider();
      await deliverNow(a, result.created[0]!.emailDeliveryId!, 1, provider);
      expect(provider.sent[0]!.subject).toBe("Escalated: leave for Meera");
      expect(provider.sent[0]!.text).toContain("Ravi missed the deadline. Please act.");
      // The in-app text is the default: the override was for the email channel only.
      expect((await ownerPrisma.notification.findUniqueOrThrow({ where: { id: result.created[0]!.notificationId } })).title).toBe("leave request from Meera was not decided in time");

      // Another tenant is unaffected.
      const bList = await clientFor(bAdmin).get<{ items: { isOverridden: boolean }[] }>(`${SETTINGS}/notification-templates`);
      expect(bList.body.items.every((item) => !item.isOverridden)).toBe(true);

      const reset = await adminClient.delete<TemplateBody>(url("NT-03", "email"));
      expect(reset.status).toBe(200);
      expect(reset.body.item.isOverridden).toBe(false);
      const after = await raise(a, { type: "NT-03", recipients: [admin.id], data: { requesterName: "Meera", requestType: "leave", approverName: "Ravi" } });
      const second = captureProvider();
      await deliverNow(a, after.created[0]!.emailDeliveryId!, 1, second);
      expect(second.sent[0]!.subject).toBe("Escalated: leave request from Meera");

      const actions = (await ownerPrisma.auditLog.findMany({ where: { tenantId: a.id, recordType: "NotificationTemplateOverride", recordId: "NT-03:email" }, orderBy: { createdAt: "asc" } })).map((row) => row.action);
      expect(actions).toEqual(["notification_template.update", "notification_template.reset"]);
    });

    it("an in-app override changes the stored title and body of new notifications", async () => {
      await adminClient.request("PUT", url("NT-02", "in_app"), { body: { subject: "Still waiting: {{requesterName}}", body: "{{thresholdPercent}}% of the time has gone." } });

      const result = await raise(a, { type: "NT-02", recipients: [admin.id], data: { requesterName: "Meera", requestType: "leave", thresholdPercent: 90 } });

      expect(await ownerPrisma.notification.findUniqueOrThrow({ where: { id: result.created[0]!.notificationId } })).toMatchObject({ title: "Still waiting: Meera", body: "90% of the time has gone." });
      await adminClient.delete(url("NT-02", "in_app"));
    });

    it.each([
      ["a salary variable", "Your {{salary}} was revised"],
      ["an amount", "Pay {{amount}}"],
      ["a variable of another type", "From {{decidedBy}}"],
      ["an unclosed section", "{{#approverName}}never closed"],
    ])("AC: an override using %s is rejected with a 400 on the body, and nothing is stored", async (_label, text) => {
      const response = await adminClient.request<ErrorBody>("PUT", url("NT-03", "email"), { body: { subject: "Fine", body: text } });

      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("body");
      expect(await ownerPrisma.notificationTemplateOverride.count({ where: { tenantId: a.id, type: "NT-03" } })).toBe(0);
    });

    it("an override with a bad subject variable is rejected on the subject", async () => {
      const response = await adminClient.request<ErrorBody>("PUT", url("NT-03", "email"), { body: { subject: "{{salary}}", body: "Fine" } });
      expect(response.status).toBe(400);
      expect(response.body.error.field).toBe("subject");
    });

    it("an unknown type, or a channel the type lacks, is a 404", async () => {
      expect((await adminClient.request("PUT", url("NT-99", "email"), { body: { subject: "a", body: "b" } })).status).toBe(404);
      expect((await adminClient.request("PUT", url("NT-05", "in_app"), { body: { subject: "a", body: "b" } })).status).toBe(404);
    });

    it("only a tenant admin may read or change templates", async () => {
      expect((await hrClient.get(`${SETTINGS}/notification-templates`)).status).toBe(403);
      expect((await ashaClient.request("PUT", url("NT-03", "email"), { body: { subject: "a", body: "b" } })).status).toBe(403);
      expect((await ashaClient.delete(url("NT-03", "email"))).status).toBe(403);
    });
  });

  // ── NT-06 ────────────────────────────────────────────────────────────────────────────────────
  describe("NT-06 role changes notify the person and the admin", () => {
    it("assigning a role writes one notice for the affected user and one for the admin, with emails, in the same transaction", async () => {
      const { user: target } = await createUser(a, Role.Employee);
      const hrRole = a.roleIds.hr_executive;

      const response = await adminClient.post(`${SETTINGS}/users/${target.id}/roles`, { roleId: hrRole, scopeEntityId: a.legalEntityId, reason: "Joined the HR team" });
      expect(response.status, response.text).toBe(201);

      const [forTarget] = await notificationsOf(target.id);
      expect(forTarget).toMatchObject({ type: "NT-06", category: "security", inApp: true });
      expect(forTarget!.body).toMatch(/was assigned to you\. Changed by/);
      expect(forTarget!.body).not.toContain("Joined the HR team");
      const adminNotes = (await notificationsOf(admin.id)).filter((row) => row.type === "NT-06" && row.body.includes("You assigned the role"));
      expect(adminNotes.length).toBeGreaterThanOrEqual(1);
      expect(await ownerPrisma.notificationDelivery.count({ where: { notificationId: forTarget!.id } })).toBe(1);
    });

    it("a change that is refused leaves no notice behind", async () => {
      const { user: target } = await createUser(a, Role.Employee);
      const before = (await notificationsOf(target.id)).length;

      const response = await adminClient.post<ErrorBody>(`${SETTINGS}/users/${target.id}/roles`, { roleId: "not-a-role", reason: "x" });

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect((await notificationsOf(target.id)).length).toBe(before);
    });
  });
});
