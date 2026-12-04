// Spec 46 hardening — (1) a pre-joiner is `active` but has not joined: no approval step and no onboarding task may land
// on them (`hasOperationallyJoined`); (2) the joining form never replaces identity numbers or dependents that HR
// recorded (decision 46-5), while EMP-006 uniqueness, masking and the joiner's own corrections keep working.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type JoinerDetailResponse, type MyJoiningResponse } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import type { RoleTemplateCode } from "../lib/access/role-templates.js";
import { buildRoutingContext, resolveStepApprover, stillEligible } from "../lib/approvals/routing.js";
import { addDaysToIso, todayInTimeZone } from "../lib/dates.js";
import { hasOperationallyJoined, notYetJoined } from "../lib/onboarding/joining-access.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { managerUserIdOn, onboardingManagerUserIds, rolePoolUserIds } from "../modules/onboarding/owners.js";
import { cleanupCreated, createTenant, createUser, grantRole, tokenFor, type TestTenant, type TestUser } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const LONG_TEST_MS = 180_000;
const JOINING = "/api/ess/joining";
const EMPLOYEES = "/api/core-hr/employees";

describe("spec 46 hardening — operational eligibility and joining-form data integrity", { timeout: LONG_TEST_MS }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let today: string;
  let hr: ApiClient;
  let hrUser: TestUser;
  let managerEmployee: Prisma.EmployeeModel;
  let managerUser: TestUser;

  const client = (user: TestUser) => createClient(server.baseUrl, tokenFor(user));
  const put = <T>(as: ApiClient, path: string, body: unknown) => as.request<T>("PUT", path, { body });
  const audits = (action: string, recordId: string) => ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action, recordId } });

  const addEmployee = async (name: string, joinedAt: string, managerId: string): Promise<string> => {
    const response = await hr.post<{ item: { id: string } }>(EMPLOYEES, {
      name,
      email: `${name.toLowerCase().replaceAll(" ", ".")}.${tenant.marker}@test.example`,
      joinedAt,
      legalEntityId: tenant.legalEntityId,
      managerId,
    });
    expect(response.status, response.text).toBe(201);
    return response.body.item.id;
  };
  const loginFor = async (employeeId: string, templates?: RoleTemplateCode[]): Promise<{ user: TestUser; api: ApiClient }> => {
    const employee = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
    const { user } = await createUser(tenant, Role.Employee, { employee, ...(templates ? { templates } : {}) });
    return { user, api: client(user) };
  };
  const inTx = <T>(fn: Parameters<typeof tenantTransaction<T>>[0]) => inTenant(tenant.id, () => tenantTransaction(fn));

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant({ timezone: "UTC" });
    today = todayInTimeZone("UTC");
    hrUser = (await createUser(tenant, Role.Hr)).user;
    hr = client(hrUser);
    const manager = await createUser(tenant, Role.Manager);
    managerUser = manager.user;
    managerEmployee = manager.employee!;
  }, LONG_TEST_MS);

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  describe("operational eligibility: active is not joined", () => {
    let preJoinerId: string;
    let preJoinerUser: TestUser;
    let reportId: string;
    let reportUser: TestUser;

    beforeAll(async () => {
      // A new team lead joining next week, already holding the manager and IT pool roles; a joined employee who already
      // reports to them.
      preJoinerId = await addEmployee("Incoming Lead", addDaysToIso(today, 7), managerEmployee.id);
      preJoinerUser = (await loginFor(preJoinerId, ["manager", "it_asset_manager", "hr_admin"])).user;
      reportId = await addEmployee("Existing Report", addDaysToIso(today, -30), preJoinerId);
      reportUser = (await loginFor(reportId)).user;
    }, LONG_TEST_MS);

    it("the shared helper: the pre-joiner is active but not joined; a joined employee is joined", async () => {
      const status = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: preJoinerId }, select: { status: true } });
      expect(status.status).toBe("active");
      await inTx(async (tx) => {
        expect(await hasOperationallyJoined(tx, tenant.id, preJoinerId)).toBe(false);
        expect(await hasOperationallyJoined(tx, tenant.id, reportId)).toBe(true);
        expect(await hasOperationallyJoined(tx, tenant.id, managerEmployee.id)).toBe(true);
        expect([...(await notYetJoined(tx, tenant.id, [preJoinerId, reportId, managerEmployee.id]))]).toEqual([preJoinerId]);
      });
    });

    it("approval routing passes over a reporting manager who has not joined yet (never routes to them)", async () => {
      await inTx(async (tx) => {
        const rc = await buildRoutingContext(tx, tenant.id, { userId: reportUser.id, employeeId: reportId });
        const resolved = await resolveStepApprover(rc, { kind: "reporting_manager", level: 1 } as never, new Set());
        expect(resolved.approver?.userId).not.toBe(preJoinerUser.id);
        expect(resolved.passedOver.some((reason) => reason.includes("has not joined yet"))).toBe(true);
        expect(await stillEligible(rc, preJoinerUser.id, new Set())).toContain("has not joined yet");
        // HR fallback (hr_admin holders) skips them too.
        const hrStep = await resolveStepApprover(rc, { kind: "role", roleCode: "hr_admin" } as never, new Set());
        expect(hrStep.approver?.userId).not.toBe(preJoinerUser.id);
      });
    });

    it("onboarding owners: a pre-joiner is never a manager owner, a pool member or the HR fallback", async () => {
      const it1 = (await createUser(tenant, Role.Employee, { templates: ["employee", "it_asset_manager"] })).user;
      await inTx(async (tx) => {
        const placement = { id: reportId, tenantId: tenant.id, legalEntityId: tenant.legalEntityId, branchId: null, departmentId: null, designationId: null };
        const pool = await rolePoolUserIds(tx, tenant.roleIds.it_asset_manager, placement);
        expect(pool).toContain(it1.id);
        expect(pool).not.toContain(preJoinerUser.id);
        // Existing Report's primary manager today is the pre-joiner: no owner, so the item falls back to HR.
        expect(await managerUserIdOn(tx, tenant.id, reportId, today)).toBeNull();
        const hrOwners = await onboardingManagerUserIds(tx, tenant.id, reportId);
        expect(hrOwners).toContain(hrUser.id);
        expect(hrOwners).not.toContain(preJoinerUser.id);
      });
    });

    it("a joined manager is still resolved as the owner", async () => {
      await inTx(async (tx) => {
        expect(await managerUserIdOn(tx, tenant.id, preJoinerId, addDaysToIso(today, 7))).toBe(managerUser.id);
      });
    });
  });

  describe("joining form never replaces what HR recorded (decision 46-5)", () => {
    let joinerId: string;
    let joiner: ApiClient;

    beforeAll(async () => {
      joinerId = await addEmployee("Prefilled Joiner", addDaysToIso(today, 10), managerEmployee.id);
      joiner = (await loginFor(joinerId)).api;
      // HR records a PAN and the dependents before the joiner opens the form.
      const pan = await put(hr, `${EMPLOYEES}/${joinerId}/statutory-ids/pan`, { idNumber: "BHRPK4321L", expiresOn: null });
      expect(pan.status, pan.text).toBe(200);
      const dependents = await put(hr, `${EMPLOYEES}/${joinerId}/dependents`, {
        items: [{ name: "Asha Kumar", relationship: "Spouse", phone: null, dateOfBirth: null, isMedicalRelevant: null }],
      });
      expect(dependents.status, dependents.text).toBe(200);
    }, LONG_TEST_MS);

    it("the form shows HR's PAN and dependents as recorded by HR, masked", async () => {
      const form = await joiner.get<MyJoiningResponse>(JOINING);
      expect(form.status, form.text).toBe(200);
      expect(form.body.values.statutory).toEqual([{ type: "pan", last4: "321L", expiresOn: null, recordedByHr: true }]);
      expect(form.body.values.dependentsRecordedByHr).toBe(true);
      expect(JSON.stringify(form.body)).not.toContain("BHRPK4321L");
    });

    it("a draft cannot overwrite HR's PAN: 409, the stored number and its audit trail unchanged", async () => {
      const before = await ownerPrisma.statutoryIdentifier.findFirstOrThrow({ where: { employeeId: joinerId, type: "pan" } });
      const auditsBefore = await audits("statutory_id.update", joinerId);
      const response = await put<ErrorBody>(joiner, `${JOINING}/sections/statutory`, { items: [{ type: "pan", idNumber: "ZZZPK9999Z" }] });
      expect(response.status).toBe(409);
      expect(response.body.error.message).toContain("HR has already recorded");
      const after = await ownerPrisma.statutoryIdentifier.findFirstOrThrow({ where: { employeeId: joinerId, type: "pan" } });
      expect(after.valueHash).toBe(before.valueHash);
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      expect(await audits("statutory_id.update", joinerId)).toBe(auditsBefore);
    });

    it("a mixed save is refused as a whole (nothing partial is written)", async () => {
      const response = await put(joiner, `${JOINING}/sections/statutory`, { items: [{ type: "uan", idNumber: "100200300400" }, { type: "pan", idNumber: "ZZZPK9999Z" }] });
      expect(response.status).toBe(409);
      expect(await ownerPrisma.statutoryIdentifier.count({ where: { employeeId: joinerId, type: "uan" } })).toBe(0);
    });

    it("a draft cannot replace HR's dependents: 409, the list unchanged", async () => {
      const response = await put<ErrorBody>(joiner, `${JOINING}/sections/dependents`, { items: [] });
      expect(response.status).toBe(409);
      const rows = await ownerPrisma.dependentContact.findMany({ where: { employeeId: joinerId, kind: "dependent" } });
      expect(rows.map((row) => row.name)).toEqual(["Asha Kumar"]);
    });

    it("the joiner may add a missing UAN and correct their own entry until HR verifies it", async () => {
      const added = await put<MyJoiningResponse>(joiner, `${JOINING}/sections/statutory`, { items: [{ type: "uan", idNumber: "100200300400" }] });
      expect(added.status, added.text).toBe(200);
      expect(added.body.values.statutory.find((row) => row.type === "uan")).toEqual({ type: "uan", last4: "0400", expiresOn: null, recordedByHr: false });
      const corrected = await put<MyJoiningResponse>(joiner, `${JOINING}/sections/statutory`, { items: [{ type: "uan", idNumber: "100200300401" }] });
      expect(corrected.status, corrected.text).toBe(200);
      expect(corrected.body.values.statutory.find((row) => row.type === "uan")?.last4).toBe("0401");
    });

    it("once HR corrects the joiner's number on the record, it is HR's and the form can no longer change it", async () => {
      expect((await put(hr, `${EMPLOYEES}/${joinerId}/statutory-ids/uan`, { idNumber: "100200300402", expiresOn: null })).status).toBe(200);
      const form = await joiner.get<MyJoiningResponse>(JOINING);
      expect(form.body.values.statutory.find((row) => row.type === "uan")).toMatchObject({ last4: "0402", recordedByHr: true });
      expect((await put(joiner, `${JOINING}/sections/statutory`, { items: [{ type: "uan", idNumber: "100200300403" }] })).status).toBe(409);
    });

    it("the section can still be submitted as HR recorded it, and a verified item stays locked", async () => {
      expect((await joiner.post(`${JOINING}/items/statutory/submit`)).status).toBe(200);
      expect((await hr.post(`/api/onboarding/joiners/${joinerId}/items/statutory/verify`)).status).toBe(200);
      const locked = await put<ErrorBody>(joiner, `${JOINING}/sections/statutory`, { items: [{ type: "passport", idNumber: "K1234567" }] });
      expect(locked.status).toBe(409);
      expect(locked.body.error.message).toContain("verified");
    });

    it("EMP-006 still refuses another joiner's copy of a number HR recorded", async () => {
      const otherId = await addEmployee("Second Joiner", addDaysToIso(today, 12), managerEmployee.id);
      const { api: other } = await loginFor(otherId);
      const clash = await put<ErrorBody>(other, `${JOINING}/sections/statutory`, { items: [{ type: "pan", idNumber: "BHRPK4321L" }] });
      expect(clash.status).toBe(409);
      expect(clash.body.error.message).not.toContain("BHRPK4321L");
      expect(await ownerPrisma.statutoryIdentifier.count({ where: { employeeId: otherId } })).toBe(0);
    });

    it("a joiner with nothing recorded by HR enters dependents freely (and the list stays theirs to correct)", async () => {
      const freshId = await addEmployee("Fresh Joiner", addDaysToIso(today, 14), managerEmployee.id);
      const { api: fresh } = await loginFor(freshId);
      const saved = await put<MyJoiningResponse>(fresh, `${JOINING}/sections/dependents`, {
        items: [{ name: "Ravi Joiner", relationship: "Son", phone: null, dateOfBirth: null, isMedicalRelevant: null }],
      });
      expect(saved.status, saved.text).toBe(200);
      expect(saved.body.values.dependentsRecordedByHr).toBe(false);
      const replaced = await put<MyJoiningResponse>(fresh, `${JOINING}/sections/dependents`, { items: [] });
      expect(replaced.status, replaced.text).toBe(200);
    });
  });

  describe("permissions: field-protected verification, cancellation, department scope", () => {
    let inDept: string;
    let outDept: string;
    let orgAdmin: ApiClient;
    let hrExec: ApiClient;
    let plain: ApiClient;
    let inDeptJoiner: ApiClient;
    const ONB = "/api/onboarding/joiners";
    const joiningAudits = (recordId: string) =>
      ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, recordId, action: { startsWith: "joining." }, NOT: { action: { in: ["joining.open", "joining.item_submit"] } } } });

    beforeAll(async () => {
      const d1 = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `Dept A ${tenant.marker}` } });
      const d2 = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `Dept B ${tenant.marker}` } });
      const create = async (name: string, departmentId: string) => {
        const response = await hr.post<{ item: { id: string } }>(EMPLOYEES, {
          name,
          email: `${name.toLowerCase().replaceAll(" ", ".")}.${tenant.marker}@test.example`,
          joinedAt: addDaysToIso(today, 9),
          legalEntityId: tenant.legalEntityId,
          managerId: managerEmployee.id,
          departmentId,
        });
        expect(response.status, response.text).toBe(201);
        return response.body.item.id;
      };
      inDept = await create("Dept A Joiner", d1.id);
      outDept = await create("Dept B Joiner", d2.id);
      orgAdmin = client((await createUser(tenant, Role.Hr, { templates: ["organization_admin"] })).user);
      const exec = (await createUser(tenant, Role.Hr, { templates: ["employee"] })).user;
      await grantRole(tenant, exec.id, "hr_executive", { scopeDepartmentId: d1.id });
      hrExec = client(exec);
      plain = client((await createUser(tenant, Role.Employee)).user);
      inDeptJoiner = (await loginFor(inDept)).api;

      expect((await put(inDeptJoiner, `${JOINING}/sections/statutory`, { items: [{ type: "uan", idNumber: "900800700600" }] })).status).toBe(200);
      for (const key of ["statutory", "dependents"]) expect((await inDeptJoiner.post(`${JOINING}/items/${key}/submit`)).status).toBe(200);
    }, LONG_TEST_MS);

    it("verifying identity numbers or dependents needs the field permission: onboarding:manage alone is 403, unaudited", async () => {
      const before = await joiningAudits(inDept);
      for (const key of ["statutory", "dependents", "bank"]) {
        const refused = await orgAdmin.post<ErrorBody>(`${ONB}/${inDept}/items/${key}/verify`);
        expect([403, 409], `${key}: ${refused.text}`).toContain(refused.status);
        if (key !== "bank") expect(refused.status).toBe(403);
        expect((await orgAdmin.post(`${ONB}/${inDept}/items/${key}/return`, { reason: "Check it" })).status).not.toBe(200);
      }
      const detail = await orgAdmin.get<JoinerDetailResponse>(`${ONB}/${inDept}`);
      expect(detail.status, detail.text).toBe(200);
      expect(detail.body.items.find((item) => item.key === "statutory")?.canVerify).toBe(false);
      expect(await joiningAudits(inDept)).toBe(before);
      // HR Admin holds field:statutory_id:write and field:medical:write.
      expect((await hr.post(`${ONB}/${inDept}/items/statutory/verify`)).status).toBe(200);
      expect((await hr.post(`${ONB}/${inDept}/items/dependents/verify`)).status).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, recordId: inDept, action: "joining.item_verify" } })).toBe(2);
    });

    it("bank review: HR Admin without field:bank:read sees no bank accounts on the record and cannot verify bank (403)", async () => {
      // HR Admin holds no bank grant (bank stays Payroll Admin's by default): the record omits the key, so the review
      // panel shows the bank-permission message and offers no Verify.
      const record = await hr.get<{ item: Record<string, unknown> }>(`${EMPLOYEES}/${inDept}`);
      expect(record.status, record.text).toBe(200);
      expect(record.body.item).not.toHaveProperty("bankAccounts");
      expect(JSON.stringify(record.body)).not.toContain("accountNumber");
      const verify = await hr.post<ErrorBody>(`${ONB}/${inDept}/items/bank/verify`);
      expect(verify.status).toBe(403);
      const detail = await hr.get<JoinerDetailResponse>(`${ONB}/${inDept}`);
      expect(detail.body.items.find((item) => item.key === "bank")?.canVerify ?? false).toBe(false);
    });

    it("department scope: an HR Executive reaches joiners in their department only; others are 404", async () => {
      const list = await hrExec.get<{ items: { employeeId: string }[] }>(ONB);
      expect(list.status, list.text).toBe(200);
      expect(list.body.items.map((item) => item.employeeId)).toContain(inDept);
      expect(list.body.items.map((item) => item.employeeId)).not.toContain(outDept);
      expect((await hrExec.get(`${ONB}/${inDept}`)).status).toBe(200);
      expect((await hrExec.get(`${ONB}/${outDept}`)).status).toBe(404);
      expect((await hrExec.post(`${ONB}/${outDept}/confirm`)).status).toBe(404);
      expect((await hrExec.post(`${ONB}/${outDept}/cancel`, { reason: "Not mine" })).status).toBe(404);
      expect(await joiningAudits(outDept)).toBe(0);
      // No field permission comes with the department grant.
      expect((await hrExec.post(`${ONB}/${inDept}/items/bank/verify`)).status).not.toBe(200);
    });

    it("cancellation: refused without onboarding:manage and for the joiner themselves; HR Executive may cancel in scope", async () => {
      expect((await plain.post(`${ONB}/${outDept}/cancel`, { reason: "No" })).status).toBe(403);
      const self = await inDeptJoiner.post<ErrorBody>(`${ONB}/${inDept}/cancel`, { reason: "No" });
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe("PRE_JOINING_RESTRICTED");
      expect((await hrExec.post(`${ONB}/${inDept}/cancel`, { reason: "" })).status).toBe(400);
      expect(await joiningAudits(inDept)).toBe(2);
      const cancelled = await hrExec.post<JoinerDetailResponse>(`${ONB}/${inDept}/cancel`, { reason: "Declined the offer" });
      expect(cancelled.status, cancelled.text).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, recordId: inDept, action: "joining.cancel" } })).toBe(1);
    });
  });
});
