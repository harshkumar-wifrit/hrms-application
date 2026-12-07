// Protected administrative accounts (PLT-004; PRD §7 rules 2, 4, 6; decision D-78-4), against real Postgres.
//
// A person who administers roles or security settings (holds role:assign, role:manage or settings:manage, from a role
// or an individual Allow) is a PROTECTED target. Ordinary HR permissions — employee:write, roster:assign, shift:manage
// — are company-wide and must not, on their own, change a protected target's employee record, shift, roster or
// security settings. The actor must hold the authority that could take those administrative roles away from the
// target (role:assign; role:manage for a target who manages roles). Refusals are 403 and leave the database untouched.
//
// Read access is unchanged: the employee record and roster remain visible where the permission already reached them.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import {
  cleanupCreated,
  createEmployee,
  createTenant,
  createUser,
  grantRole,
  tokenFor,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";

const EMP = "/api/core-hr/employees";
const SET = "/api/settings";
const ROSTER = "/api/roster";
const SHIFTS = "/api/shifts";
const rand = (): string => randomBytes(4).toString("hex");

type Person = { user: TestUser; employeeId: string; client: ApiClient; cookie: string };

describe("PLT-004 protected administrative accounts — target-aware authorization", () => {
  let server: TestServer;

  // The company: one Super Admin, one Organization Admin, and the actors the matrix names.
  let t: TestTenant;
  let superAdmin: Person;
  let orgAdmin: Person;
  let hrAdmin: Person;
  let hrExecutive: Person;
  let manager: Person;
  let teamLead: Person;
  let employee: Person;
  let customRoleHolder: Person;
  let multiRole: Person;
  let ordinary: { id: string };
  let superAdminShift: string;

  const person = async (user: TestUser, employeeId: string | null): Promise<Person> => {
    const session = tokenFor(user);
    return { user, employeeId: employeeId ?? "", client: createClient(server.baseUrl, session), cookie: session.cookie };
  };

  /** A text/csv body, sent as the raw bytes the bulk endpoints read (the JSON client would encode it). */
  const postCsv = async (who: Person, path: string, csv: string) => {
    const response = await fetch(`${server.baseUrl}${path}`, { method: "POST", headers: { "content-type": "text/csv", cookie: who.cookie }, body: csv });
    return { status: response.status, text: await response.text() };
  };

  /** A custom role written straight to the database as the owner — no checks, no audit. */
  const customRole = async (grants: readonly (readonly [string, string])[]) => {
    const suffix = rand();
    const role = await ownerPrisma.roleDefinition.create({ data: { tenantId: t.id, code: `custom_${suffix}`, name: `Custom ${suffix}` } });
    for (const [permission, scope] of grants) {
      await ownerPrisma.roleGrant.create({ data: { tenantId: t.id, roleId: role.id, permission, scope: scope as never } });
    }
    return role;
  };

  /** The state a refused write must leave untouched, for one employee: the record, its roster and its audit trail. */
  const footprint = async (employeeId: string) => {
    const employee = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { name: true, joinedAt: true, managerId: true, departmentId: true } });
    const assignments = await ownerPrisma.shiftAssignment.count({ where: { employeeId } });
    const overrides = await ownerPrisma.rosterOverride.count({ where: { employeeId } });
    const audits = await ownerPrisma.auditLog.count({ where: { recordId: employeeId } });
    const events = await ownerPrisma.employmentEvent.count({ where: { employeeId } });
    return JSON.stringify({ employee, assignments, overrides, audits, events });
  };

  const expectRefusedUntouched = async (attempt: () => Promise<{ status: number; text: string }>, employeeId: string, status = 403) => {
    const before = await footprint(employeeId);
    const response = await attempt();
    expect(response.status, response.text).toBe(status);
    expect(await footprint(employeeId)).toBe(before);
  };

  const expectDeniedAndDbSame = async (attempt: () => Promise<{ status: number; text: string }>, userId: string) => {
    const before = JSON.stringify(await ownerPrisma.userRole.findMany({ where: { userId }, select: { roleId: true, scopeEntityId: true, scopeBranchId: true, scopeDepartmentId: true }, orderBy: { id: "asc" } }));
    const response = await attempt();
    expect(response.status, response.text).toBe(403);
    expect(JSON.stringify(await ownerPrisma.userRole.findMany({ where: { userId }, select: { roleId: true, scopeEntityId: true, scopeBranchId: true, scopeDepartmentId: true }, orderBy: { id: "asc" } }))).toBe(before);
  };

  const patchEmployeeName = (who: ApiClient, employeeId: string, name: string) =>
    who.request<ErrorBody>("PATCH", `${EMP}/${employeeId}`, {
      body: { name, email: null, phone: null, joinedAt: "2024-01-15", legalEntityId: t.legalEntityId, status: "active" },
    });

  beforeAll(async () => {
    server = await startTestServer();
    t = await createTenant();

    const su = await createUser(t, Role.TenantAdmin);
    superAdmin = await person(su.user, su.employee!.id);
    const oa = await createUser(t, Role.Hr, { templates: ["organization_admin"] });
    orgAdmin = await person(oa.user, oa.employee!.id);
    const hr = await createUser(t, Role.Hr);
    hrAdmin = await person(hr.user, hr.employee!.id);

    const hx = await createUser(t, Role.Hr, { templates: [] });
    await grantRole(t, hx.user.id, "hr_executive", { scopeEntityId: t.legalEntityId });
    hrExecutive = await person(hx.user, hx.employee!.id);

    const mgr = await createUser(t, Role.Manager);
    manager = await person(mgr.user, mgr.employee!.id);
    const lead = await createUser(t, Role.Employee, { templates: ["team_lead"] });
    teamLead = await person(lead.user, lead.employee!.id);
    const emp = await createUser(t, Role.Employee);
    employee = await person(emp.user, emp.employee!.id);

    const custom = await createUser(t, Role.Hr, { templates: [] });
    const role = await customRole([
      ["employee:read", "all"],
      ["employee:write", "all"],
      ["roster:assign", "all"],
      ["shift:manage", "all"],
    ]);
    await ownerPrisma.userRole.create({ data: { tenantId: t.id, userId: custom.user.id, roleId: role.id, grantedBy: "system" } });
    customRoleHolder = await person(custom.user, custom.employee!.id);

    const multi = await createUser(t, Role.Hr, { templates: ["hr_admin", "organization_admin"] });
    multiRole = await person(multi.user, multi.employee!.id);

    ordinary = await createEmployee(t, { name: `Ordinary ${rand()}` });

    // A shift to assign, created by the Super Admin (who holds shift:manage).
    const created = await superAdmin.client.post<{ shift: { id: string } }>(SHIFTS, {
      code: `DAY-${rand()}`, name: "Day", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60,
    });
    expect(created.status, created.text).toBe(201);
    superAdminShift = created.body.shift.id;
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // ── A. HR Admin against protected administrators: employee records ───────────────────────────
  describe("A. HR Admin — protected administrators' employee records", () => {
    it("PATCH the Super Admin's employee record is refused and the record is unchanged", async () => {
      await expectRefusedUntouched(() => patchEmployeeName(hrAdmin.client, superAdmin.employeeId, "Hacked Name"), superAdmin.employeeId);
    });

    it("PATCH the Organization Admin's employee record is refused and the record is unchanged", async () => {
      await expectRefusedUntouched(() => patchEmployeeName(hrAdmin.client, orgAdmin.employeeId, "Hacked Name"), orgAdmin.employeeId);
    });

    it("PUT personal details, statutory ID and a job-change event on a protected administrator are refused", async () => {
      await expectRefusedUntouched(
        () => hrAdmin.client.request<ErrorBody>("PUT", `${EMP}/${superAdmin.employeeId}/personal`, { body: { nationality: "Changed" } }),
        superAdmin.employeeId,
      );
      await expectRefusedUntouched(
        () => hrAdmin.client.request<ErrorBody>("PUT", `${EMP}/${superAdmin.employeeId}/statutory-ids/pan`, { body: { idNumber: "ABCDE1234F" } }),
        superAdmin.employeeId,
      );
      await expectRefusedUntouched(
        () => hrAdmin.client.request<ErrorBody>("POST", `${EMP}/${superAdmin.employeeId}/events`, {
          body: { type: "manager_change", effectiveDate: "2026-12-10", reason: "Reproduction", changes: { managerId: null } },
        }),
        superAdmin.employeeId,
      );
    });

    it("HR Admin keeps editing ordinary employees and their own personal details", async () => {
      const ok = await patchEmployeeName(hrAdmin.client, ordinary.id, "Ordinary Renamed");
      expect(ok.status, ok.text).toBe(200);
      const own = await patchEmployeeName(hrAdmin.client, hrAdmin.employeeId, "HR Admin Renamed");
      expect(own.status, own.text).toBe(200);
    });

    it("a custom role holding employee:write across the company is refused on the Super Admin record too", async () => {
      await expectRefusedUntouched(() => patchEmployeeName(customRoleHolder.client, superAdmin.employeeId, "Custom Hack"), superAdmin.employeeId);
    });

    it("an HR Executive scoped to the entity is refused on the protected administrator in that entity", async () => {
      await expectRefusedUntouched(() => patchEmployeeName(hrExecutive.client, superAdmin.employeeId, "Exec Hack"), superAdmin.employeeId);
    });
  });

  // ── B. Shifts, roster and bulk assignment to protected accounts ──────────────────────────────
  describe("B. HR Admin — protected administrators' shifts and roster", () => {
    const assign = (who: ApiClient, employeeId: string, effectiveFrom = "2026-12-10") =>
      who.post<ErrorBody>(`${ROSTER}/assignments`, { employeeId, shiftId: superAdminShift, effectiveFrom, reason: "Reproduction" });

    it("assigning a shift to the Super Admin is refused and writes no assignment", async () => {
      await expectRefusedUntouched(() => assign(hrAdmin.client, superAdmin.employeeId), superAdmin.employeeId);
    });

    it("assigning a shift to the Organization Admin is refused", async () => {
      await expectRefusedUntouched(() => assign(hrAdmin.client, orgAdmin.employeeId), orgAdmin.employeeId);
    });

    it("a roster override on a protected administrator is refused", async () => {
      await expectRefusedUntouched(
        () => hrAdmin.client.post<ErrorBody>(`${ROSTER}/overrides`, { employeeId: superAdmin.employeeId, date: "2026-12-11", shiftId: superAdminShift, reason: "Reproduction" }),
        superAdmin.employeeId,
      );
    });

    it("ending or cancelling a protected administrator's existing assignment is refused", async () => {
      // Written as the owner: the Super Admin holds no roster:assign by design (spec 49), so no route can set this up.
      const assignment = await ownerPrisma.shiftAssignment.create({
        data: { tenantId: t.id, employeeId: superAdmin.employeeId, shiftId: superAdminShift, effectiveFrom: new Date("2026-12-20T00:00:00.000Z"), createdBy: "system", reason: "Setup" },
      });
      await expectRefusedUntouched(
        () => hrAdmin.client.post<ErrorBody>(`${ROSTER}/assignments/${assignment.id}/end`, { endDate: "2026-12-25", reason: "Reproduction" }),
        superAdmin.employeeId,
      );
      await expectRefusedUntouched(() => hrAdmin.client.delete<ErrorBody>(`${ROSTER}/assignments/${assignment.id}`), superAdmin.employeeId);
    });

    it("the Organization Admin may still assign an ordinary employee a shift, but not a protected one", async () => {
      const ok = await assign(orgAdmin.client, ordinary.id, "2027-03-01");
      expect(ok.status, ok.text).toBe(201);
      await expectRefusedUntouched(() => assign(orgAdmin.client, superAdmin.employeeId), superAdmin.employeeId);
    });
  });

  // ── C. Role and permission administration (regression: already refused by the role guards) ──────
  describe("C. role and permission administration stays out of reach", () => {
    let superAdminRoleId: string;
    beforeAll(() => {
      superAdminRoleId = t.roleIds.super_admin;
    });

    it("HR Admin cannot edit the Super Admin role's permissions, clone it, or change any role assignment", async () => {
      await expectDeniedAndDbSame(
        () => hrAdmin.client.request<ErrorBody>("PATCH", `${SET}/roles/${superAdminRoleId}/grants`, { body: { grants: [] } }),
        superAdmin.user.id,
      );
      const clone = await hrAdmin.client.post<ErrorBody>(`${SET}/roles/${superAdminRoleId}/clone`, { name: "Copy" });
      expect(clone.status).toBe(403);
      await expectDeniedAndDbSame(() => hrAdmin.client.post<ErrorBody>(`${SET}/users/${superAdmin.user.id}/roles`, { roleId: t.roleIds.hr_admin }), superAdmin.user.id);
      await expectDeniedAndDbSame(
        () => hrAdmin.client.request<ErrorBody>("PATCH", `${SET}/users/${superAdmin.user.id}/role`, { body: { role: "employee", reason: "Reproduction" } }),
        superAdmin.user.id,
      );
    });

    it("HR Admin cannot change, disable or reset a protected administrator's permissions or login", async () => {
      await expectDeniedAndDbSame(
        () => hrAdmin.client.request<ErrorBody>("PUT", `${SET}/users/${superAdmin.user.id}/permissions`, { body: { changes: [] } }),
        superAdmin.user.id,
      );
      const disabled = await hrAdmin.client.post<ErrorBody>(`${SET}/users/${orgAdmin.user.id}/disable`);
      expect(disabled.status).toBe(403);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: orgAdmin.user.id }, select: { status: true } })).status).toBe("active");
      const reset = await hrAdmin.client.post<ErrorBody>(`${SET}/users/${superAdmin.user.id}/mfa/reset`, { reason: "Reproduction" });
      expect(reset.status).toBe(403);
    });

    it("Organization Admin cannot give or take away Super Admin, nor change a Super Admin's login or permissions", async () => {
      await expectDeniedAndDbSame(() => orgAdmin.client.post<ErrorBody>(`${SET}/users/${hrAdmin.user.id}/roles`, { roleId: superAdminRoleId, reason: "Reproduction" }), hrAdmin.user.id);
      const superRoleAssignment = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: superAdmin.user.id, roleId: superAdminRoleId } });
      await expectDeniedAndDbSame(
        () => orgAdmin.client.post<ErrorBody>(`${SET}/users/${superAdmin.user.id}/roles/${superRoleAssignment.id}/revoke`, { reason: "Reproduction" }),
        superAdmin.user.id,
      );
      await expectDeniedAndDbSame(
        () => orgAdmin.client.request<ErrorBody>("PUT", `${SET}/users/${superAdmin.user.id}/permissions`, { body: { changes: [] } }),
        superAdmin.user.id,
      );
      expect((await orgAdmin.client.request<ErrorBody>("PATCH", `${SET}/users/${superAdmin.user.id}/role`, { body: { role: "employee", reason: "Reproduction" } })).status).toBe(403);
    });

    it("Organization Admin cannot edit the Super Admin's employee record, but still edits an ordinary one", async () => {
      await expectRefusedUntouched(() => patchEmployeeName(orgAdmin.client, superAdmin.employeeId, "Org Admin Hack"), superAdmin.employeeId);
      const ok = await patchEmployeeName(orgAdmin.client, ordinary.id, "Ordinary Org Edit");
      expect(ok.status, ok.text).toBe(200);
    });

    it("a multi-role user (HR Admin plus Organization Admin) cannot reach the Super Admin's record: their role:manage is missing", async () => {
      await expectRefusedUntouched(() => patchEmployeeName(multiRole.client, superAdmin.employeeId, "Multi Hack"), superAdmin.employeeId);
      await expectDeniedAndDbSame(
        () => multiRole.client.request<ErrorBody>("PATCH", `${SET}/roles/${superAdminRoleId}/grants`, { body: { grants: [] } }),
        superAdmin.user.id,
      );
    });
  });

  // ── D. Ordinary and self access: nothing legitimate is removed ───────────────────────────────
  describe("D. legitimate access is preserved", () => {
    it("the Super Admin edits the Organization Admin's and an ordinary employee's record", async () => {
      expect((await patchEmployeeName(superAdmin.client, orgAdmin.employeeId, "Org Admin By Super")).status).toBe(200);
      expect((await patchEmployeeName(superAdmin.client, ordinary.id, "Ordinary By Super")).status).toBe(200);
    });

    it("an Organization Admin may edit another Organization Admin's record (equal authority to give and take the role)", async () => {
      const second = await createUser(t, Role.Hr, { templates: ["organization_admin"] });
      const response = await patchEmployeeName(orgAdmin.client, second.employee!.id, "Peer Org Admin");
      expect(response.status, response.text).toBe(200);
    });

    it("an employee with only self-service cannot change any employee record", async () => {
      const response = await patchEmployeeName(employee.client, ordinary.id, "Employee Hack");
      expect(response.status).toBe(403);
    });

    it("a team lead and a manager cannot edit the Super Admin's record", async () => {
      await expectRefusedUntouched(() => patchEmployeeName(manager.client, superAdmin.employeeId, "Mgr Hack"), superAdmin.employeeId, 403);
      await expectRefusedUntouched(() => patchEmployeeName(teamLead.client, superAdmin.employeeId, "Lead Hack"), superAdmin.employeeId, 403);
    });
  });

  // ── F. Bulk runs: targets are judged one by one, in the preview and again at confirm ───────────
  describe("F. bulk assignment runs", () => {
    let bulkTenant: TestTenant;
    let bulkSuper: Person;
    let bulkHr: Person;
    let bulkExec: Person;
    let bulkShift: string;
    const bulkCode = `BULK-${rand()}`;
    let peerA: { id: string; code: string };
    let peerB: { id: string; code: string };
    let bulkOrgAdmin: Person;

    beforeAll(async () => {
      bulkTenant = await createTenant();
      const su = await createUser(bulkTenant, Role.TenantAdmin);
      bulkSuper = await person(su.user, su.employee!.id);
      const oa = await createUser(bulkTenant, Role.Hr, { templates: ["organization_admin"] });
      bulkOrgAdmin = await person(oa.user, oa.employee!.id);
      const hr = await createUser(bulkTenant, Role.Hr);
      bulkHr = await person(hr.user, hr.employee!.id);
      const ex = await createUser(bulkTenant, Role.Hr, { templates: [] });
      await grantRole(bulkTenant, ex.user.id, "hr_executive", { scopeEntityId: bulkTenant.legalEntityId });
      bulkExec = await person(ex.user, ex.employee!.id);
      peerA = await createEmployee(bulkTenant, { name: "Peer A" }).then((row) => ({ id: row.id, code: row.code }));
      peerB = await createEmployee(bulkTenant, { name: "Peer B" }).then((row) => ({ id: row.id, code: row.code }));
      const created = await bulkSuper.client.post<{ shift: { id: string } }>(SHIFTS, {
        code: bulkCode, name: "Bulk", kind: "fixed", effectiveFrom: "2024-01-01", startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60,
      });
      expect(created.status, created.text).toBe(201);
      bulkShift = created.body.shift.id;
    });

    const filterBody = (filter: Record<string, unknown>, from: string) => ({ filter, shiftId: bulkShift, effectiveFrom: from, reason: "Reproduction" });

    it("a branch-wide run leaves out the protected administrators and assigns everyone else, with the same result at confirm", async () => {
      const body = filterBody({ legalEntityId: bulkTenant.legalEntityId }, "2027-05-01");
      const preview = await bulkHr.client.post<{ rows: { employeeId: string | null }[]; fingerprint: string; canConfirm: boolean }>(`${ROSTER}/bulk/filter/preview`, body);
      expect(preview.status, preview.text).toBe(200);
      const ids = preview.body.rows.map((row) => row.employeeId);
      expect(ids).not.toContain(bulkSuper.employeeId);
      expect(ids).not.toContain(bulkOrgAdmin.employeeId);
      expect(ids).toContain(peerA.id);

      const confirm = await bulkHr.client.post<{ applied: number } & ErrorBody>(`${ROSTER}/bulk/filter/confirm`, { ...body, fingerprint: preview.body.fingerprint });
      expect(confirm.status, confirm.text).toBe(201);
      expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: bulkSuper.employeeId, effectiveFrom: new Date("2027-05-01T00:00:00.000Z") } })).toBe(0);
      expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: bulkOrgAdmin.employeeId, effectiveFrom: new Date("2027-05-01T00:00:00.000Z") } })).toBe(0);
      expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: peerA.id, effectiveFrom: new Date("2027-05-01T00:00:00.000Z") } })).toBe(1);
    });

    it("naming a protected administrator in the selection blocks the run like any out-of-scope name, and writes nothing", async () => {
      const body = filterBody({ employeeIds: [bulkSuper.employeeId, peerB.id] }, "2027-06-01");
      const preview = await bulkHr.client.post<{ canConfirm: boolean; fingerprint: string; rows: { employeeId: string | null; status: string }[] }>(`${ROSTER}/bulk/filter/preview`, body);
      expect(preview.status, preview.text).toBe(200);
      expect(preview.body.canConfirm).toBe(false);
      const before = await footprint(bulkSuper.employeeId);
      const confirm = await bulkHr.client.post<ErrorBody>(`${ROSTER}/bulk/filter/confirm`, { ...body, fingerprint: preview.body.fingerprint });
      expect(confirm.status, confirm.text).toBe(409);
      expect(await footprint(bulkSuper.employeeId)).toBe(before);
      expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: peerB.id, effectiveFrom: new Date("2027-06-01T00:00:00.000Z") } })).toBe(0);
    });

    it("a CSV run naming a protected administrator is refused at confirm and changes no one", async () => {
      const superCode = (await ownerPrisma.employee.findUniqueOrThrow({ where: { id: bulkSuper.employeeId }, select: { code: true } })).code;
      const csv = "\uFEFFemployee_code,shift_code,rotation_name\r\n" + `${peerB.code},${bulkCode},\r\n${superCode},${bulkCode},\r\n`;
      const before = await footprint(bulkSuper.employeeId);
      const preview = await postCsv(bulkHr, `${ROSTER}/bulk/csv/preview?effectiveFrom=2027-07-01`, csv);
      expect(preview.status, preview.text).toBe(200);
      const confirm = await postCsv(bulkHr, `${ROSTER}/bulk/csv/confirm?effectiveFrom=2027-07-01`, csv);
      expect(confirm.status, confirm.text).toBeGreaterThanOrEqual(400);
      expect(await footprint(bulkSuper.employeeId)).toBe(before);
      expect(await ownerPrisma.shiftAssignment.count({ where: { employeeId: peerB.id, effectiveFrom: new Date("2027-07-01T00:00:00.000Z") } })).toBe(0);
    });

    it("a selection narrowed by employeeIds stays narrowed inside the actor's scope (the selection is not replaced by the scope)", async () => {
      // HR Executive reaches the whole legal entity, so the scope clause is set; the selection must still apply.
      const body = filterBody({ employeeIds: [peerA.id] }, "2027-08-01");
      const preview = await bulkExec.client.post<{ total: number; rows: { employeeId: string | null }[] }>(`${ROSTER}/bulk/filter/preview`, body);
      expect(preview.status, preview.text).toBe(200);
      expect(preview.body.rows.map((row) => row.employeeId)).toEqual([peerA.id]);
    });

    it("an HR Executive's bulk run cannot reach a protected administrator in their entity", async () => {
      const body = filterBody({ legalEntityId: bulkTenant.legalEntityId }, "2027-09-01");
      const preview = await bulkExec.client.post<{ rows: { employeeId: string | null }[] }>(`${ROSTER}/bulk/filter/preview`, body);
      expect(preview.status, preview.text).toBe(200);
      expect(preview.body.rows.map((row) => row.employeeId)).not.toContain(bulkSuper.employeeId);
    });
  });

  // ── G. What the screens offer agrees with what the API allows ───────────────────────────────
  describe("G. target-specific allowed actions (display agrees with the write path)", () => {
    type RecordDetail = { item: { canEdit: Record<string, boolean> } };
    type RosterRows = { rows: { employee: { id: string }; canAssign: boolean }[] };

    it("the record offers no edit control on a protected administrator to HR, and offers it on an ordinary employee", async () => {
      const protectedView = await hrAdmin.client.get<RecordDetail>(`${EMP}/${superAdmin.employeeId}`);
      expect(protectedView.status, protectedView.text).toBe(200);
      for (const section of ["core", "personal", "education", "emergencyContacts", "dependents", "bank", "statutory", "notice"]) {
        expect(protectedView.body.item.canEdit[section], section).toBe(false);
      }
      const ordinaryView = await hrAdmin.client.get<RecordDetail>(`${EMP}/${ordinary.id}`);
      expect(ordinaryView.body.item.canEdit.core).toBe(true);
    });

    it("the Super Admin still sees their own and an ordinary employee's record as editable", async () => {
      expect((await superAdmin.client.get<RecordDetail>(`${EMP}/${orgAdmin.employeeId}`)).body.item.canEdit.core).toBe(true);
      expect((await superAdmin.client.get<RecordDetail>(`${EMP}/${ordinary.id}`)).body.item.canEdit.core).toBe(true);
    });

    it("the roster offers no assignment on a protected administrator to HR, and offers it on ordinary staff", async () => {
      const table = await hrAdmin.client.get<RosterRows>(`${ROSTER}/assignment-table?pageSize=100`);
      expect(table.status, table.text).toBe(200);
      const byId = new Map(table.body.rows.map((row) => [row.employee.id, row.canAssign]));
      expect(byId.get(superAdmin.employeeId)).toBe(false);
      expect(byId.get(orgAdmin.employeeId)).toBe(false);
      expect(byId.get(ordinary.id)).toBe(true);
    });

    it("the roster's week view says the same as the assignment table", async () => {
      const week = await hrAdmin.client.get<RosterRows>(`${ROSTER}?date=2026-12-10&view=week&pageSize=100`);
      expect(week.status, week.text).toBe(200);
      const row = week.body.rows.find((item) => item.employee.id === superAdmin.employeeId);
      expect(row?.canAssign).toBe(false);
    });
  });

  // ── H. Sessions, two-factor reset, main role and disable on protected accounts ───────────────
  describe("H. security settings on protected administrators", () => {
    let settingsOnlyActor: Person;
    let settingsAndAssignActor: Person;

    beforeAll(async () => {
      const so = await createUser(t, Role.Hr, { templates: [] });
      await ownerPrisma.userRole.create({ data: { tenantId: t.id, userId: so.user.id, roleId: (await customRole([["settings:manage", "all"]])).id, grantedBy: "system" } });
      settingsOnlyActor = await person(so.user, so.employee!.id);
      const sa = await createUser(t, Role.Hr, { templates: [] });
      await ownerPrisma.userRole.create({
        data: { tenantId: t.id, userId: sa.user.id, roleId: (await customRole([["settings:manage", "all"], ["role:assign", "all"]])).id, grantedBy: "system" },
      });
      settingsAndAssignActor = await person(sa.user, sa.employee!.id);
    });

    it("a settings manager cannot sign a protected administrator out of every device, and nothing is revoked", async () => {
      const before = await ownerPrisma.refreshToken.count({ where: { userId: superAdmin.user.id, revokedAt: null } });
      const response = await settingsOnlyActor.client.request<ErrorBody>("DELETE", `${SET}/users/${superAdmin.user.id}/sessions`);
      expect(response.status, response.text).toBe(403);
      expect(await ownerPrisma.refreshToken.count({ where: { userId: superAdmin.user.id, revokedAt: null } })).toBe(before);
    });

    it("a settings manager still signs an ordinary person out", async () => {
      const response = await settingsOnlyActor.client.request<ErrorBody>("DELETE", `${SET}/users/${employee.user.id}/sessions`);
      expect(response.status, response.text).toBe(200);
    });

    it("a settings manager cannot reset a protected administrator's two-factor sign-in (refused before the factor is even looked at)", async () => {
      const response = await settingsOnlyActor.client.post<ErrorBody>(`${SET}/users/${superAdmin.user.id}/mfa/reset`, { reason: "Reproduction" });
      expect(response.status, response.text).toBe(403);
    });

    it("a settings manager cannot change a protected administrator's main role", async () => {
      await expectDeniedAndDbSame(
        () => settingsOnlyActor.client.request<ErrorBody>("PATCH", `${SET}/users/${orgAdmin.user.id}/role`, { body: { role: "employee", reason: "Reproduction" } }),
        orgAdmin.user.id,
      );
    });

    it("someone with role:assign and settings:manage still cannot disable a Super Admin (the role manager's authority is needed)", async () => {
      const response = await settingsAndAssignActor.client.post<ErrorBody>(`${SET}/users/${superAdmin.user.id}/disable`);
      expect(response.status, response.text).toBe(403);
      expect((await ownerPrisma.user.findUniqueOrThrow({ where: { id: superAdmin.user.id }, select: { status: true } })).status).toBe("active");
    });

    it("the users list tells the viewer which people they may administer (canAdminister), so the screen hides the rest", async () => {
      const list = await orgAdmin.client.get<{ items: { id: string; canAdminister?: boolean }[] }>(`${SET}/users`);
      expect(list.status, list.text).toBe(200);
      const byId = new Map(list.body.items.map((item) => [item.id, item.canAdminister]));
      expect(byId.get(superAdmin.user.id)).toBe(false);
      expect(byId.get(employee.user.id)).toBe(true);
      const superList = await superAdmin.client.get<{ items: { id: string; canAdminister?: boolean }[] }>(`${SET}/users`);
      expect(superList.body.items.every((item) => item.canAdminister === true)).toBe(true);
    });
  });

  // ── E. Tenant isolation ──────────────────────────────────────────────────────────────────────
  describe("E. another tenant's protected administrator is invisible", () => {
    it("HR Admin of tenant A gets a 404 for tenant B's Super Admin record", async () => {
      const other = await createTenant();
      const otherSuper = await createUser(other, Role.TenantAdmin);
      const before = await footprint(otherSuper.employee!.id);
      const response = await patchEmployeeName(hrAdmin.client, otherSuper.employee!.id, "Cross Tenant");
      expect(response.status).toBe(404);
      expect(await footprint(otherSuper.employee!.id)).toBe(before);
    });
  });
});
