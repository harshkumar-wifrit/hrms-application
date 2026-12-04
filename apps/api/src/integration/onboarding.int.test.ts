// Spec 46 — onboarding: pre-joining access, the joining form (ONB-001), templates (ONB-002), joining confirmation and
// cancellation (AU-07), module tasks (TSK-006), NT-19 and the probation end date (W-4 step 6). Real Postgres, real app.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type JoinerDetailResponse, type MyJoiningResponse, type OnboardingTemplateDetail, type TaskListResponse } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { probationEndFor } from "../modules/onboarding/probation.js";
import { runOnboardingTaskScan } from "../modules/onboarding/task-scan.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const LONG_TEST_MS = 180_000;
const ONBOARDING = "/api/onboarding";
const JOINING = "/api/ess/joining";
const PDF = (text: string): Buffer => Buffer.from(`%PDF-1.7\n${text}\n%%EOF\n`);

describe("spec 46 — onboarding, joining form and module tasks", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let other: TestTenant;
  let today: string;
  let hr: ApiClient;
  let hrBank: ApiClient;
  let managerClient: ApiClient;
  let it1: ApiClient;
  let it2: ApiClient;
  let otherHr: ApiClient;
  let managerEmployee: Prisma.EmployeeModel;
  let managerUser: TestUser;
  let it1User: TestUser;
  let it2User: TestUser;
  let hrUser: TestUser;
  let templateId: string;
  let joinerId: string;
  let joinerUser: TestUser;
  let joiner: ApiClient;

  const client = (user: { id: string; tenantId: string | null; role: Role }) => createClient(server.baseUrl, tokenFor(user));
  const put = <T>(as: ApiClient, path: string, body: unknown) => as.request<T>("PUT", path, { body });
  const audits = async (action: string, recordId?: string) =>
    ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action, ...(recordId ? { recordId } : {}) } });
  const notices = (type: string, userId: string) => ownerPrisma.notification.count({ where: { tenantId: tenant.id, type, userId } });

  /** HR adds an employee through the API (the same create path as the wizard and the import). */
  const addEmployee = async (name: string, joinedAt: string): Promise<string> => {
    const response = await hr.post<{ item: { id: string } }>("/api/core-hr/employees", {
      name,
      email: `${name.toLowerCase().replaceAll(" ", ".")}.${tenant.marker}@test.example`,
      joinedAt,
      legalEntityId: tenant.legalEntityId,
      managerId: managerEmployee.id,
    });
    expect(response.status, response.text).toBe(201);
    return response.body.item.id;
  };
  const loginFor = async (employeeId: string): Promise<{ user: TestUser; api: ApiClient }> => {
    const employee = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
    const { user } = await createUser(tenant, Role.Employee, { employee });
    return { user, api: client(user) };
  };

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant({ timezone: "UTC" });
    other = await createTenant({ timezone: "UTC" });
    today = todayInTimeZone("UTC");

    hrUser = (await createUser(tenant, Role.Hr)).user;
    hr = client(hrUser);
    hrBank = client((await createUser(tenant, Role.Hr, { templates: ["hr_admin", "payroll_admin"] })).user);
    const manager = await createUser(tenant, Role.Manager);
    managerUser = manager.user;
    managerEmployee = manager.employee!;
    managerClient = client(managerUser);
    it1User = (await createUser(tenant, Role.Employee, { templates: ["employee", "it_asset_manager"] })).user;
    it2User = (await createUser(tenant, Role.Employee, { templates: ["employee", "it_asset_manager"] })).user;
    it1 = client(it1User);
    it2 = client(it2User);
    otherHr = client((await createUser(other, Role.Hr)).user);

    // Settings → Onboarding: a company-wide template, published.
    const created = await hr.post<{ item: OnboardingTemplateDetail }>(`${ONBOARDING}/templates`, { name: "Company onboarding", matchType: "all", matchId: null });
    expect(created.status, created.text).toBe(201);
    templateId = created.body.item.id;
    const draft = await put<{ item: OnboardingTemplateDetail }>(hr, `${ONBOARDING}/templates/${templateId}/draft`, {
      items: [
        { key: "laptop", title: "Prepare laptop", description: null, owner: { type: "role", roleId: tenant.roleIds.it_asset_manager }, dueOffsetDays: -3, reminderLeadDays: 2 },
        { key: "welcome", title: "Welcome meeting", description: null, owner: { type: "manager" }, dueOffsetDays: 0, reminderLeadDays: 1 },
      ],
    });
    expect(draft.status, draft.text).toBe(200);
    const published = await hr.post<{ item: OnboardingTemplateDetail }>(`${ONBOARDING}/templates/${templateId}/publish`, { changeReason: "First checklist" });
    expect(published.status, published.text).toBe(200);
    expect(published.body.item.publishedVersion).toBe(1);

    joinerId = await addEmployee("Future Joiner", addDaysToIso(today, 7));
    ({ user: joinerUser, api: joiner } = await loginFor(joinerId));
  }, LONG_TEST_MS);

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  describe("pre-joining access (decision 46-1)", () => {
    it("adding an employee with a later joining date opens a pending joining and the joiner's form tasks, audited", async () => {
      const joining = await ownerPrisma.employeeJoining.findUniqueOrThrow({ where: { employeeId: joinerId } });
      expect(joining.status).toBe("pending");
      const formTasks = await ownerPrisma.task.findMany({ where: { tenantId: tenant.id, sourceType: "joining_form", sourceId: joining.id } });
      expect(formTasks.length).toBeGreaterThanOrEqual(8);
      expect(formTasks.every((task) => task.ownerType === "joiner" && task.status === "open")).toBe(true);
      expect(await audits("joining.open", joinerId)).toBe(1);
    });

    it("test 3: a joiner before day one reaches only the joining form, their notifications and /me", async () => {
      const own = await joiner.get<ErrorBody>(`/api/core-hr/employees/${joinerId}`);
      expect(own.status).toBe(403);
      expect(own.body.error.code).toBe("PRE_JOINING_RESTRICTED");
      expect((await joiner.get<ErrorBody>("/api/tasks")).body.error.code).toBe("PRE_JOINING_RESTRICTED");
      expect((await joiner.get<ErrorBody>("/api/self-service/profile-changes")).body.error.code).toBe("PRE_JOINING_RESTRICTED");
      expect((await joiner.get<ErrorBody>("/api/documents/expiring")).status).toBe(403);
      expect((await joiner.get("/api/notifications")).status).toBe(200);
      const me = await joiner.get<{ user: { joining?: { state: string; joiningDate: string } } }>("/api/auth/me");
      expect(me.status).toBe(200);
      expect(me.body.user.joining).toEqual({ state: "pre_joining", joiningDate: addDaysToIso(today, 7) });
      const form = await joiner.get<MyJoiningResponse>(JOINING);
      expect(form.status, form.text).toBe(200);
      expect(form.body.joiningDate).toBe(addDaysToIso(today, 7));
      expect(form.body.items.every((item) => item.status === "not_started")).toBe(true);
    });

    it("refuses to move a pending joiner's joining date on the record (the join event is the authority)", async () => {
      const response = await hr.patch<ErrorBody>(`/api/core-hr/employees/${joinerId}`, {
        name: "Future Joiner",
        email: `future.joiner.${tenant.marker}@test.example`,
        joinedAt: addDaysToIso(today, 9),
        legalEntityId: tenant.legalEntityId,
        managerId: managerEmployee.id,
      });
      expect(response.status, response.text).toBe(400);
      expect(response.body.error.field).toBe("joinedAt");
    });
  });

  describe("joining form (ONB-001)", () => {
    it("test 3: bank details entered by the joiner stay pending and never come back unmasked", async () => {
      const saved = await put<MyJoiningResponse>(joiner, `${JOINING}/sections/bank`, {
        accountNumber: "50100123456789",
        ifsc: "HDFC0001234",
        bankName: "HDFC Bank",
        holderName: "Future Joiner",
        effectiveFrom: addDaysToIso(today, 7),
      });
      expect(saved.status, saved.text).toBe(200);
      expect(JSON.stringify(saved.body)).not.toContain("50100123456789");
      expect(JSON.stringify(saved.body)).not.toContain("HDFC0001234");
      expect(saved.body.values.bank).toMatchObject({ accountLast4: "6789", status: "pending" });
      const accounts = await ownerPrisma.bankAccount.findMany({ where: { tenantId: tenant.id, employeeId: joinerId } });
      expect(accounts.map((account) => [account.status, account.isPrimary])).toEqual([["pending", false]]);
      expect(JSON.stringify(accounts[0]!.accountNumber)).not.toContain("50100123456789");
      expect(await audits("bank_account.pending_create", joinerId)).toBe(1);

      const submitted = await joiner.post<MyJoiningResponse>(`${JOINING}/items/bank/submit`);
      expect(submitted.status, submitted.text).toBe(200);
      expect(submitted.body.items.find((item) => item.key === "bank")?.status).toBe("submitted");
      expect(await audits("joining.item_submit", joinerId)).toBe(1);
      // Locked while HR looks at it.
      expect((await put(joiner, `${JOINING}/sections/bank`, { accountNumber: "50100999999999", ifsc: "HDFC0001234", bankName: "HDFC Bank", holderName: "Future Joiner", effectiveFrom: addDaysToIso(today, 7) })).status).toBe(409);
    });

    it("verifying bank needs field:bank:write on top of onboarding:manage; then the account becomes the primary", async () => {
      const refused = await hr.post<ErrorBody>(`${ONBOARDING}/joiners/${joinerId}/items/bank/verify`);
      expect(refused.status).toBe(403);
      const verified = await hrBank.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${joinerId}/items/bank/verify`);
      expect(verified.status, verified.text).toBe(200);
      expect(verified.body.items.find((item) => item.key === "bank")?.status).toBe("verified");
      const accounts = await ownerPrisma.bankAccount.findMany({ where: { tenantId: tenant.id, employeeId: joinerId } });
      expect(accounts.map((account) => [account.status, account.isPrimary])).toEqual([["active", true]]);
      expect(await audits("joining.item_verify", joinerId)).toBe(1);
      expect(await audits("bank_account.create", joinerId)).toBe(1);
    });

    it("test 3: HR returns education with a reason → the task reopens, the joiner is told once, and can correct it", async () => {
      const education = { items: [{ level: "graduate", institution: "Example Institute", field: "Computer Science", yearFrom: 2017, yearTo: null, grade: null }] };
      expect((await put(joiner, `${JOINING}/sections/education`, education)).status).toBe(200);
      expect(await audits("employee.education_update", joinerId)).toBe(1);
      expect((await joiner.post(`${JOINING}/items/education/submit`)).status).toBe(200);
      const joining = await ownerPrisma.employeeJoining.findUniqueOrThrow({ where: { employeeId: joinerId } });
      const task = () => ownerPrisma.task.findFirstOrThrow({ where: { sourceType: "joining_form", sourceId: joining.id, itemKey: "education" } });
      expect((await task()).status).toBe("done");

      const returned = await hr.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${joinerId}/items/education/return`, { reason: "Add your graduation year" });
      expect(returned.status, returned.text).toBe(200);
      expect((await task()).status).toBe("open");
      expect(await notices("NT-19-RETURNED", joinerUser.id)).toBe(1);
      const notice = await ownerPrisma.notification.findFirstOrThrow({ where: { tenantId: tenant.id, type: "NT-19-RETURNED", userId: joinerUser.id } });
      expect(JSON.stringify(notice)).not.toContain("graduation year");
      expect(await audits("joining.item_return", joinerId)).toBe(1);

      const form = await joiner.get<MyJoiningResponse>(JOINING);
      expect(form.body.items.find((item) => item.key === "education")).toMatchObject({ status: "returned", returnReason: "Add your graduation year" });
      expect((await put(joiner, `${JOINING}/sections/education`, { items: [{ ...education.items[0], yearTo: 2021 }] })).status).toBe(200);
      expect((await joiner.post(`${JOINING}/items/education/submit`)).status).toBe(200);
      expect((await task()).status).toBe("done");
    });

    it("identity numbers keep EMP-006 uniqueness and come back masked", async () => {
      const saved = await put<MyJoiningResponse>(joiner, `${JOINING}/sections/statutory`, { items: [{ type: "pan", idNumber: "ABCPE1234F" }] });
      expect(saved.status, saved.text).toBe(200);
      expect(JSON.stringify(saved.body)).not.toContain("ABCPE1234F");
      expect(saved.body.values.statutory).toEqual([{ type: "pan", last4: "234F", expiresOn: null, recordedByHr: false }]);
      expect(await audits("statutory_id.create", joinerId)).toBe(1);
      const someoneElse = await addEmployee("Clash Joiner", addDaysToIso(today, 8));
      const { api: clash } = await loginFor(someoneElse);
      expect((await put(clash, `${JOINING}/sections/statutory`, { items: [{ type: "pan", idNumber: "ABCPE1234F" }] })).status).toBe(409);
    });

    it("uploads a mandatory document through spec 36 for the joiner's own record and submits it", async () => {
      const type = await ownerPrisma.documentType.findFirstOrThrow({ where: { tenantId: tenant.id, code: "id_proof" } });
      const bytes = PDF("id proof");
      const started = await joiner.post<{ item: { id: string }; upload: { url: string; headers: Record<string, string> } }>(`${JOINING}/documents/upload-url`, {
        typeId: type.id,
        filename: "id.pdf",
        contentType: "application/pdf",
        sizeBytes: bytes.length,
      });
      expect(started.status, started.text).toBe(201);
      const putFile = await fetch(`${server.baseUrl}${new URL(started.body.upload.url).pathname}`, { method: "PUT", headers: started.body.upload.headers, body: new Uint8Array(bytes) });
      expect(putFile.status).toBe(200);
      expect((await joiner.post(`${JOINING}/documents/${started.body.item.id}/confirm`)).status).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "document.upload" } })).toBeGreaterThan(0);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "document.confirm" } })).toBeGreaterThan(0);
      expect((await joiner.post(`${JOINING}/items/${encodeURIComponent(`document:${type.id}`)}/submit`)).status).toBe(200);
      // Another employee's id cannot be named: the route only ever uses the session's own record.
      const otherType = await joiner.post<ErrorBody>(`${JOINING}/documents/upload-url`, { typeId: "not-a-type", filename: "x.pdf", contentType: "application/pdf", sizeBytes: 10 });
      expect(otherType.status).toBe(400);
    });
  });

  describe("joining confirmation (AU-07) and tasks (TSK-006)", () => {
    it("test 1 + 2: confirming creates one bundle — laptop due −3 days for the IT pool, welcome on day 0 for the manager — NT-19 once each", async () => {
      const confirmed = await hr.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${joinerId}/confirm`);
      expect(confirmed.status, confirmed.text).toBe(200);
      const tasks = confirmed.body.bundle!.tasks;
      expect(tasks.map((task) => [task.title, task.dueDate]).sort()).toEqual([
        ["Prepare laptop", addDaysToIso(today, 4)],
        ["Welcome meeting", addDaysToIso(today, 7)],
      ]);
      const rows = await ownerPrisma.task.findMany({ where: { tenantId: tenant.id, sourceType: "onboarding", subjectEmployeeId: joinerId } });
      const laptop = rows.find((row) => row.itemKey === "laptop")!;
      expect(laptop.ownerType).toBe("role_pool");
      expect([...laptop.ownerUserIds].sort()).toEqual([it1User.id, it2User.id].sort());
      expect(rows.find((row) => row.itemKey === "welcome")!.ownerUserIds).toEqual([managerUser.id]);
      for (const id of [it1User.id, it2User.id, managerUser.id]) expect(await notices("NT-19", id)).toBe(1);

      const again = await hr.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${joinerId}/confirm`);
      expect(again.status).toBe(200);
      expect(await ownerPrisma.taskBundle.count({ where: { tenantId: tenant.id, subjectEmployeeId: joinerId } })).toBe(1);
      expect(await ownerPrisma.task.count({ where: { tenantId: tenant.id, sourceType: "onboarding", subjectEmployeeId: joinerId } })).toBe(2);
      for (const id of [it1User.id, it2User.id, managerUser.id]) expect(await notices("NT-19", id)).toBe(1);
      expect(await audits("joining.confirm", joinerId)).toBe(1);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "task.bundle_create" } })).toBe(1);
      // Still before day one: confirming does not open the product.
      expect((await joiner.get(`/api/core-hr/employees/${joinerId}`)).status).toBe(403);
    });

    it("test 8: a template edit publishes a new version; the bundle created earlier keeps its items", async () => {
      expect((await put(hr, `${ONBOARDING}/templates/${templateId}/draft`, {
        items: [{ key: "badge", title: "Print access badge", description: null, owner: { type: "user", userId: hrUser.id }, dueOffsetDays: -1, reminderLeadDays: 0 }],
      })).status).toBe(200);
      const published = await hr.post<{ item: OnboardingTemplateDetail }>(`${ONBOARDING}/templates/${templateId}/publish`, { changeReason: "Badge instead" });
      expect(published.body.item.versions.map((version) => [version.version, version.status])).toEqual([[2, "published"], [1, "superseded"]]);
      const titles = (await ownerPrisma.task.findMany({ where: { tenantId: tenant.id, sourceType: "onboarding", subjectEmployeeId: joinerId } })).map((task) => task.title).sort();
      expect(titles).toEqual(["Prepare laptop", "Welcome meeting"]);
      expect(await audits("onboarding_template.publish", templateId)).toBe(2);
      expect(await audits("onboarding_template.draft_save", templateId)).toBe(2);
      expect(await audits("onboarding_template.create", templateId)).toBe(1);
    });

    it("test 9: a manager without onboarding:manage sees only tasks they own; another tenant's joiner and task are 404", async () => {
      expect((await managerClient.get(`${ONBOARDING}/joiners`)).status).toBe(403);
      const mine = await managerClient.get<TaskListResponse>("/api/tasks");
      expect(mine.status).toBe(200);
      expect(mine.body.items.map((task) => task.title)).toEqual(["Welcome meeting"]);
      expect(JSON.stringify(mine.body)).not.toMatch(/accountLast4|idNumber|dateOfBirth/);
      // Owning a task opens the task, not the record.
      expect([403, 404]).toContain((await it1.get(`/api/core-hr/employees/${joinerId}`)).status);

      expect((await otherHr.get(`${ONBOARDING}/joiners/${joinerId}`)).status).toBe(404);
      expect((await otherHr.post(`${ONBOARDING}/joiners/${joinerId}/confirm`)).status).toBe(404);
      const laptop = await ownerPrisma.task.findFirstOrThrow({ where: { tenantId: tenant.id, itemKey: "laptop", subjectEmployeeId: joinerId } });
      expect((await otherHr.post(`/api/tasks/${laptop.id}/complete`, {})).status).toBe(404);
      expect((await managerClient.post(`/api/tasks/${laptop.id}/complete`, {})).status).toBe(404);
    });

    it("test 5: the daily scan sends the reminder and the overdue notice once per task (owners and HR), and a rerun sends nothing", async () => {
      const scanOn = (day: string) => inTenant(tenant.id, () => runOnboardingTaskScan(new Date(`${day}T12:00:00.000Z`)));
      const first = await scanOn(addDaysToIso(today, 6));
      expect(first.reminders).toBeGreaterThanOrEqual(1);
      expect(first.overdue).toBeGreaterThanOrEqual(1);
      expect(await notices("NT-19-DUE", managerUser.id)).toBe(1);
      for (const id of [it1User.id, it2User.id, hrUser.id]) expect(await notices("NT-19-OVERDUE", id)).toBeGreaterThanOrEqual(1);
      const overdueBefore = await ownerPrisma.notification.count({ where: { tenantId: tenant.id, type: "NT-19-OVERDUE" } });

      const rerun = await scanOn(addDaysToIso(today, 6));
      expect(rerun).toEqual({ dayOne: 0, reminders: 0, overdue: 0 });
      expect(await notices("NT-19-DUE", managerUser.id)).toBe(1);
      expect(await ownerPrisma.notification.count({ where: { tenantId: tenant.id, type: "NT-19-OVERDUE" } })).toBe(overdueBefore);
    });

    it("test 6: both IT/Asset Managers see the pool task; one completes it and it leaves both lists", async () => {
      const titles = async (api: ApiClient) => (await api.get<TaskListResponse>("/api/tasks")).body.items.map((task) => task.title);
      expect(await titles(it1)).toContain("Prepare laptop");
      expect(await titles(it2)).toContain("Prepare laptop");
      const laptop = await ownerPrisma.task.findFirstOrThrow({ where: { tenantId: tenant.id, itemKey: "laptop", subjectEmployeeId: joinerId } });
      const done = await it1.post<{ item: { status: string; completedBy: string | null } }>(`/api/tasks/${laptop.id}/complete`, { note: "Imaged and handed over" });
      expect(done.status, done.text).toBe(200);
      expect(done.body.item.status).toBe("done");
      expect(await titles(it1)).not.toContain("Prepare laptop");
      expect(await titles(it2)).not.toContain("Prepare laptop");
      expect((await it2.post(`/api/tasks/${laptop.id}/complete`, {})).status).toBe(409);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "task.complete", recordId: laptop.id } })).toBe(1);
    });
  });

  describe("day one and probation (W-4 step 6)", () => {
    const openJoining = (employeeId: string) =>
      ownerPrisma.employeeJoining.create({ data: { tenantId: tenant.id, employeeId, status: "pending", createdBy: "system" } });

    beforeAll(async () => {
      await ownerPrisma.policyVersion.create({
        data: {
          tenantId: tenant.id,
          policyType: "probation_period",
          scopeType: "none",
          scopeId: "",
          version: 1,
          effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
          config: { schemaVersion: 1, length: 6, unit: "months" },
          status: "active",
          changeReason: "Test probation rule",
          createdBy: "system",
        },
      });
    });

    it("an unconfirmed joiner whose date has come is still restricted; confirming opens the product and sets probation from policy", async () => {
      const joinedOn = addDaysToIso(today, -2);
      const id = await addEmployee("Late Confirm", joinedOn);
      await openJoining(id);
      const { api } = await loginFor(id);
      const blocked = await api.get<ErrorBody>(`/api/core-hr/employees/${id}`);
      expect(blocked.body.error.code).toBe("PRE_JOINING_RESTRICTED");
      expect((await api.get<{ user: { joining?: { state: string } } }>("/api/auth/me")).body.user.joining?.state).toBe("awaiting_confirmation");

      const confirmed = await hr.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${id}/confirm`);
      expect(confirmed.status, confirmed.text).toBe(200);
      const expected = probationEndFor(joinedOn, { schemaVersion: 1, length: 6, unit: "months" });
      expect(confirmed.body.joiner.probationEndDate).toBe(expected);
      expect(await audits("employee.probation_set", id)).toBe(1);
      expect((await api.get(`/api/core-hr/employees/${id}`)).status).toBe(200);

      // test 7: a confirmation event clears it.
      const event = await hr.post(`/api/core-hr/employees/${id}/events`, { type: "confirmation", effectiveDate: today, reason: "Probation complete" });
      expect([200, 201]).toContain(event.status);
      expect((await ownerPrisma.employee.findUniqueOrThrow({ where: { id } })).probationEndDate).toBeNull();
      expect(await audits("employee.probation_cleared", id)).toBe(1);
    });

    it("a confirmed joiner whose date has come has joined: the joining cannot be cancelled, and nothing changes", async () => {
      const id = await addEmployee("Joined Already", addDaysToIso(today, -1));
      await openJoining(id);
      const { user } = await loginFor(id);
      const pending = await hr.get<JoinerDetailResponse>(`${ONBOARDING}/joiners/${id}`);
      expect(pending.body.canCancel).toBe(true);
      expect((await hr.post(`${ONBOARDING}/joiners/${id}/confirm`)).status).toBe(200);

      const detail = await hr.get<JoinerDetailResponse>(`${ONBOARDING}/joiners/${id}`);
      expect(detail.body.canCancel).toBe(false);
      const refused = await hr.post<ErrorBody>(`${ONBOARDING}/joiners/${id}/cancel`, { reason: "Wrong person" });
      expect(refused.status, refused.text).toBe(409);
      expect((await ownerPrisma.employeeJoining.findUniqueOrThrow({ where: { employeeId: id } })).status).toBe("confirmed");
      expect(await ownerPrisma.employmentEvent.count({ where: { employeeId: id, type: "exit" } })).toBe(0);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } })).status).not.toBe("disabled");
      expect(await audits("joining.cancel", id)).toBe(0);
    });

    it("keeps a probation end date HR typed over the policy", async () => {
      const id = await addEmployee("Manual Probation", addDaysToIso(today, -1));
      await openJoining(id);
      const typed = await put<JoinerDetailResponse>(hr, `${ONBOARDING}/joiners/${id}/probation`, { probationEndDate: "2027-03-31", reason: "Contract says three months" });
      expect(typed.status, typed.text).toBe(200);
      const confirmed = await hr.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${id}/confirm`);
      expect(confirmed.body.joiner).toMatchObject({ probationEndDate: "2027-03-31", probationEndDateManual: true });
    });
  });

  describe("joining cancellation", () => {
    it("test 4: cancelling cancels every open task in one go, closes the employee with an exit event, disables the login — nothing deleted", async () => {
      const id = await addEmployee("No Show", addDaysToIso(today, 10));
      const { user, api } = await loginFor(id);
      expect((await hr.post(`${ONBOARDING}/joiners/${id}/confirm`)).status).toBe(200);
      const joining = await ownerPrisma.employeeJoining.findUniqueOrThrow({ where: { employeeId: id } });
      const open = await ownerPrisma.task.count({ where: { tenantId: tenant.id, subjectEmployeeId: id, status: "open" } });
      expect(open).toBeGreaterThan(2);

      const cancelled = await hr.post<JoinerDetailResponse>(`${ONBOARDING}/joiners/${id}/cancel`, { reason: "Accepted another offer" });
      expect(cancelled.status, cancelled.text).toBe(200);
      expect(cancelled.body.joiner.status).toBe("cancelled");
      expect(await ownerPrisma.task.count({ where: { tenantId: tenant.id, subjectEmployeeId: id, status: "open" } })).toBe(0);
      expect(await ownerPrisma.task.count({ where: { tenantId: tenant.id, subjectEmployeeId: id, status: "cancelled" } })).toBe(open);
      const exit = await ownerPrisma.employmentEvent.findFirstOrThrow({ where: { employeeId: id, type: "exit" } });
      expect(exit.reason).toBe("Did not join: Accepted another offer");
      expect(exit.effectiveDate.toISOString().slice(0, 10)).toBe(addDaysToIso(today, 10));
      expect(await ownerPrisma.employee.count({ where: { id } })).toBe(1);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe("disabled");
      expect((await api.get(JOINING)).status).toBe(401);
      expect(await audits("joining.cancel", id)).toBe(1);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "task.cancel", recordId: id } })).toBe(1);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "user.disable", recordId: user.id } })).toBe(1);
      expect(joining.id).toBeTruthy();

      expect((await hr.post(`${ONBOARDING}/joiners/${id}/cancel`, { reason: "Again" })).status).toBe(200);
      expect(await audits("joining.cancel", id)).toBe(1);
      expect((await hr.post(`${ONBOARDING}/joiners/${id}/confirm`)).status).toBe(409);
    });
  });

  describe("settings, list and the existing create paths", () => {
    it("lists joiners with progress for HR, and the joining-form window is a tenant setting", async () => {
      const list = await hr.get<{ items: { employeeId: string; status: string }[] }>(`${ONBOARDING}/joiners?status=all`);
      expect(list.status).toBe(200);
      expect(list.body.items.map((item) => item.employeeId)).toContain(joinerId);
      expect((await otherHr.get<{ items: unknown[] }>(`${ONBOARDING}/joiners?status=all`)).body.items).toEqual([]);

      const saved = await put<{ joiningFormDays: number }>(hr, `${ONBOARDING}/settings`, { joiningFormDays: 45, reason: "HR wants six weeks" });
      expect(saved.body.joiningFormDays).toBe(45);
      expect(await audits("tenant.joining_form_days_update")).toBe(1);
      expect((await joiner.get<MyJoiningResponse>(JOINING)).body.formClosesOn).toBe(addDaysToIso(addDaysToIso(today, 7), 45));
    });

    it("drafts can be discarded and templates archived, each audited; a second template for the same match is refused", async () => {
      expect((await put(hr, `${ONBOARDING}/templates/${templateId}/draft`, { items: [] })).status).toBe(200);
      expect((await hr.delete(`${ONBOARDING}/templates/${templateId}/draft`)).status).toBe(200);
      expect(await audits("onboarding_template.draft_discard", templateId)).toBe(1);
      expect((await hr.post(`${ONBOARDING}/templates`, { name: "Duplicate", matchType: "all", matchId: null })).status).toBe(409);
      const preview = await hr.post<{ template: { id: string } | null; tasks: { dueDate: string }[] }>(`${ONBOARDING}/templates/preview`, {
        sample: { joiningDate: "2026-12-10", legalEntityId: tenant.legalEntityId },
      });
      expect(preview.status, preview.text).toBe(200);
      expect(preview.body.template?.id).toBe(templateId);
      expect(preview.body.tasks).toEqual([expect.objectContaining({ dueDate: "2026-12-09" })]);
      expect((await hr.post(`${ONBOARDING}/templates/${templateId}/archive`, { reason: "Replaced by department lists" })).status).toBe(200);
      expect(await audits("onboarding_template.archive", templateId)).toBe(1);
    });

    it("the Add Employee wizard opens a joining for a future joiner too, and an employee joining today or earlier gets none", async () => {
      const wizard = await hr.post<{ item: { id: string } }>("/api/core-hr/employees/onboarding", {
        employee: { name: "Wizard Joiner", email: `wizard.${tenant.marker}@test.example`, joinedAt: addDaysToIso(today, 5), legalEntityId: tenant.legalEntityId },
      });
      expect(wizard.status, wizard.text).toBe(201);
      expect((await ownerPrisma.employeeJoining.findUnique({ where: { employeeId: wizard.body.item.id } }))?.status).toBe("pending");
      const past = await addEmployee("Already Joined", addDaysToIso(today, -30));
      expect(await ownerPrisma.employeeJoining.findUnique({ where: { employeeId: past } })).toBeNull();
      const { api } = await loginFor(past);
      expect((await api.get(`/api/core-hr/employees/${past}`)).status).toBe(200);
    });
  });
});
