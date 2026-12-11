// Spec 33 — versioned, effective-dated policy configuration (PLT-007, HRO-002, AC-03), against real Postgres.
// The cross-tenant and RLS sides of the two new tables are covered by the generated sweeps (isolation / rls /
// tenant-scope); this file is the behaviour: resolution by date, the database's own refusals (overlap, in-place
// edit), closed periods, drafts, scope precedence, the audit row and its rollback, and who may do what.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type PolicyPreviewResponse, type PolicyTypeDetail, type PolicyVersionItem } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { isDateLocked } from "../lib/policy/period-lock.js";
import { resolvePolicy } from "../lib/policy/resolve.js";
import { withFailingAudit, type Injection } from "../test-support/failing-audit.js";
import { cleanupCreated, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const POLICIES = "/api/settings/policies";
const TYPE = "employee_id_format";

const format = (prefix: string, overrides: Record<string, string | number> = {}): Prisma.InputJsonObject => ({
  schemaVersion: 1,
  prefix,
  separator: "-",
  padLength: 4,
  startAt: 1,
  ...overrides,
});

type Scenario = {
  tenant: TestTenant;
  adminUserId: string;
  admin: ApiClient;
  hr: ApiClient;
  manager: ApiClient;
  employee: ApiClient;
};

describe("PLT-007 / HRO-002 / AC-03 policy configuration", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  /** A tenant of its own with a user for each role, so no test sees another's versions. */
  const scenario = async (): Promise<Scenario> => {
    const tenant = await createTenant();
    const adminUser = (await createUser(tenant, Role.TenantAdmin)).user;
    return {
      tenant,
      adminUserId: adminUser.id,
      admin: createClient(server.baseUrl, tokenFor(adminUser)),
      hr: createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Hr)).user)),
      manager: createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Manager)).user)),
      employee: createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Employee)).user)),
    };
  };

  const draftBody = (effectiveFrom: string, prefix: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    scopeType: "none",
    effectiveFrom,
    config: format(prefix),
    changeReason: `Change to ${prefix}`,
    ...extra,
  });

  const createDraft = async (client: ApiClient, body: Record<string, unknown>): Promise<PolicyVersionItem> => {
    const response = await client.post<{ item: PolicyVersionItem }>(`${POLICIES}/${TYPE}/drafts`, body);
    expect(response.status, response.text).toBe(201);
    return response.body.item;
  };

  const publish = (client: ApiClient, id: string) => client.post<{ item: PolicyVersionItem } & ErrorBody>(`${POLICIES}/versions/${id}/publish`);

  /** Draft and publish in one go, expecting both to work. */
  const publishVersion = async (client: ApiClient, body: Record<string, unknown>): Promise<PolicyVersionItem> => {
    const draft = await createDraft(client, body);
    const response = await publish(client, draft.id);
    expect(response.status, response.text).toBe(200);
    return response.body.item;
  };

  const resolve = (s: Scenario, onDate: string, scope: { entityId?: string; branchId?: string } = {}) =>
    inTenant(s.tenant.id, () => resolvePolicy(s.tenant.id, TYPE, scope, onDate));

  // 1 — AC-03
  describe("AC-03 a change takes effect on its date and never rewrites an earlier one", () => {
    it("resolves 31 Oct to v1 and 1 Nov to v2 once v2 is published effective 1 Nov", async () => {
      const s = await scenario();
      const v1 = await publishVersion(s.admin, draftBody("2026-04-01", "OLD"));
      const v2 = await publishVersion(s.admin, draftBody("2026-11-01", "NEW"));

      expect(v1.version).toBe(1);
      expect(v2.version).toBe(2);

      const october = await resolve(s, "2026-10-31");
      expect(october).toMatchObject({ source: "version", version: 1, versionId: v1.id, effectiveTo: "2026-10-31" });
      expect(october.config.prefix).toBe("OLD");

      const november = await resolve(s, "2026-11-01");
      expect(november).toMatchObject({ source: "version", version: 2, versionId: v2.id, effectiveTo: null });
      expect(november.config.prefix).toBe("NEW");
    });

    it("closes the previous version the day before, and marks it superseded", async () => {
      const s = await scenario();
      const v1 = await publishVersion(s.admin, draftBody("2026-04-01", "OLD"));
      await publishVersion(s.admin, draftBody("2026-11-01", "NEW"));

      const row = await ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: v1.id } });
      expect(row.status).toBe("superseded");
      expect(row.effectiveTo?.toISOString().slice(0, 10)).toBe("2026-10-31");
    });

    it("leaves the current version in force until a future-dated version's date", async () => {
      const s = await scenario();
      await publishVersion(s.admin, draftBody("2026-04-01", "NOW"));
      await publishVersion(s.admin, draftBody("2099-01-01", "LATER"));

      const list = await s.admin.get<{ items: { type: string; current: PolicyVersionItem | null; upcoming: PolicyVersionItem | null; versionCount: number }[] }>(POLICIES);
      const summary = list.body.items.find((item) => item.type === TYPE)!;
      expect(summary.current).toMatchObject({ version: 1, inForce: true });
      expect(summary.upcoming).toMatchObject({ version: 2, inForce: false, effectiveFrom: "2099-01-01" });
      expect(summary.versionCount).toBe(2);
    });

    it("refuses a same-day version, and inserts an earlier one before the latest without a gap or overlap", async () => {
      const s = await scenario();
      await publishVersion(s.admin, draftBody("2026-11-01", "ONE"));
      const late = await createDraft(s.admin, draftBody("2026-11-01", "TWO"));

      const same = await publish(s.admin, late.id);
      expect(same.status).toBe(409);
      expect(same.body.error.message).toMatch(/already takes effect on 1 Nov 2026/);

      const earlier = await s.admin.patch<{ item: PolicyVersionItem }>(`${POLICIES}/versions/${late.id}`, {
        effectiveFrom: "2026-10-01",
        config: format("TWO"),
        changeReason: "Backdated",
      });
      expect(earlier.status).toBe(200);
      // Spec 50 timeline: an earlier-dated version is inserted in front of the existing one (PLT-007 insertion rule).
      const inserted = await publish(s.admin, late.id);
      expect(inserted.status, inserted.text).toBe(200);
      const versions = await ownerPrisma.policyVersion.findMany({
        where: { tenantId: s.tenant.id, policyType: TYPE, scopeType: "none" },
        orderBy: { effectiveFrom: "asc" },
        select: { effectiveFrom: true, effectiveTo: true, status: true },
      });
      expect(versions.map((v) => [v.effectiveFrom.toISOString().slice(0, 10), v.effectiveTo?.toISOString().slice(0, 10) ?? null, v.status])).toEqual([
        ["2026-10-01", "2026-10-31", "superseded"],
        ["2026-11-01", null, "active"],
      ]);
    });
  });

  // 2
  describe("PLT-007 the database refuses overlapping published ranges", () => {
    type RowOverrides = Pick<Prisma.PolicyVersionUncheckedCreateInput, "version" | "effectiveFrom"> & Partial<Prisma.PolicyVersionUncheckedCreateInput>;
    const row = (tenantId: string, over: RowOverrides): Prisma.PolicyVersionUncheckedCreateInput => ({
      tenantId,
      policyType: TYPE,
      config: format("X"),
      changeReason: "Seed",
      createdBy: "system",
      ...over,
    });

    it("rejects two published versions of one scope that share a day, whoever writes them", async () => {
      const s = await scenario();
      await ownerPrisma.policyVersion.create({
        data: row(s.tenant.id, { version: 1, status: "superseded", effectiveFrom: new Date("2026-01-01"), effectiveTo: new Date("2026-10-31") }),
      });

      await expect(
        ownerPrisma.policyVersion.create({
          data: row(s.tenant.id, { version: 2, status: "active", effectiveFrom: new Date("2026-10-31") }),
        }),
      ).rejects.toThrow(/PolicyVersion_no_overlap|conflicting key value violates exclusion/i);
    });

    it("rejects an open-ended version that starts inside an earlier open-ended one", async () => {
      const s = await scenario();
      await ownerPrisma.policyVersion.create({ data: row(s.tenant.id, { version: 1, status: "active", effectiveFrom: new Date("2026-01-01") }) });

      await expect(
        ownerPrisma.policyVersion.create({ data: row(s.tenant.id, { version: 2, status: "active", effectiveFrom: new Date("2030-01-01") }) }),
      ).rejects.toThrow(/PolicyVersion_no_overlap|conflicting key value violates exclusion/i);
    });

    it("accepts back-to-back ranges, other scopes, other types and other tenants", async () => {
      const s = await scenario();
      const other = await scenario();
      await ownerPrisma.policyVersion.create({
        data: row(s.tenant.id, { version: 1, status: "superseded", effectiveFrom: new Date("2026-01-01"), effectiveTo: new Date("2026-10-31") }),
      });

      for (const data of [
        row(s.tenant.id, { version: 2, status: "active", effectiveFrom: new Date("2026-11-01") }),
        row(s.tenant.id, { version: 1, policyType: "other_type", status: "active", effectiveFrom: new Date("2026-01-01") }),
        row(s.tenant.id, { version: 1, scopeType: "entity", scopeId: s.tenant.legalEntityId, status: "active", effectiveFrom: new Date("2026-01-01") }),
        row(other.tenant.id, { version: 1, status: "active", effectiveFrom: new Date("2026-01-01") }),
      ]) {
        await expect(ownerPrisma.policyVersion.create({ data })).resolves.toBeTruthy();
      }
    });

    it("lets drafts overlap anything, since a draft has no authority", async () => {
      const s = await scenario();
      await ownerPrisma.policyVersion.create({ data: row(s.tenant.id, { version: 1, status: "active", effectiveFrom: new Date("2026-01-01") }) });
      await expect(
        ownerPrisma.policyVersion.create({ data: row(s.tenant.id, { version: 2, status: "draft", effectiveFrom: new Date("2026-06-01") }) }),
      ).resolves.toBeTruthy();
    });

    it("allows one draft per scope and no more", async () => {
      const s = await scenario();
      await createDraft(s.admin, draftBody("2026-11-01", "ONE"));
      const second = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-12-01", "TWO"));
      expect(second.status).toBe(409);
      expect(second.body.error.message).toMatch(/draft for this scope is already waiting/);
    });
  });

  // 3
  describe("PLT-007 closed periods are immutable", () => {
    const lockOctober = (s: Scenario, over: Record<string, unknown> = {}) =>
      ownerPrisma.periodLock.create({
        data: {
          tenantId: s.tenant.id,
          legalEntityId: s.tenant.legalEntityId,
          kind: "payroll",
          periodStart: new Date("2026-10-01"),
          periodEnd: new Date("2026-10-31"),
          lockedBy: s.adminUserId,
          ...over,
        },
      });

    it("refuses a version effective inside a locked period, naming the period, and accepts 1 Nov", async () => {
      const s = await scenario();
      await lockOctober(s);

      const inside = await createDraft(s.admin, draftBody("2026-10-15", "INSIDE"));
      const refused = await publish(s.admin, inside.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain("1 Oct 2026 to 31 Oct 2026");
      expect(refused.body.error.message).toMatch(/payroll period/i);
      expect(refused.body.error.field).toBe("effectiveFrom");

      // Refused means untouched: still a draft, nothing closed, no audit row.
      expect((await ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: inside.id } })).status).toBe("draft");
      expect(await ownerPrisma.auditLog.count({ where: { action: "policy.publish", recordId: inside.id } })).toBe(0);

      const edited = await s.admin.patch(`${POLICIES}/versions/${inside.id}`, { effectiveFrom: "2026-11-01", config: format("NOV"), changeReason: "Move to November" });
      expect(edited.status).toBe(200);
      expect((await publish(s.admin, inside.id)).status).toBe(200);
    });

    it("refuses backdating to before the last lock, not only into it", async () => {
      const s = await scenario();
      await lockOctober(s);
      const early = await createDraft(s.admin, draftBody("2026-04-01", "EARLY"));
      const refused = await publish(s.admin, early.id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toContain("31 Oct 2026");
    });

    it("applies to a branch through its legal entity, and ignores another entity's lock", async () => {
      const s = await scenario();
      const otherEntity = await ownerPrisma.legalEntity.create({ data: { tenantId: s.tenant.id, name: `Second entity ${s.tenant.marker}` } });
      const branch = await ownerPrisma.branch.create({ data: { tenantId: s.tenant.id, legalEntityId: s.tenant.legalEntityId, name: `Branch ${s.tenant.marker}` } });
      await lockOctober(s);

      const branchDraft = await createDraft(s.admin, draftBody("2026-10-15", "BRANCH", { scopeType: "branch", scopeId: branch.id }));
      expect((await publish(s.admin, branchDraft.id)).status).toBe(409);

      const elsewhere = await createDraft(s.admin, draftBody("2026-10-15", "ELSE", { scopeType: "entity", scopeId: otherEntity.id }));
      expect((await publish(s.admin, elsewhere.id)).status).toBe(200);
    });

    it("lets a reopened period through again", async () => {
      const s = await scenario();
      await lockOctober(s, { reopenedAt: new Date(), reopenReason: "Correction needed" });
      const draft = await createDraft(s.admin, draftBody("2026-10-15", "REOPENED"));
      expect((await publish(s.admin, draft.id)).status).toBe(200);
    });

    it("reports the same problem in the preview instead of failing", async () => {
      const s = await scenario();
      await lockOctober(s);
      const preview = await s.admin.post<PolicyPreviewResponse>(`${POLICIES}/${TYPE}/preview`, {
        scopeType: "none",
        effectiveFrom: "2026-10-15",
        config: format("NEW"),
      });
      expect(preview.status).toBe(200);
      expect(preview.body.canPublish).toBe(false);
      expect(preview.body.issues[0]).toContain("1 Oct 2026 to 31 Oct 2026");
    });

    it("isDateLocked answers per entity, per kind, and ignores a reopened period", async () => {
      const s = await scenario();
      const otherEntity = await ownerPrisma.legalEntity.create({ data: { tenantId: s.tenant.id, name: `Other ${s.tenant.marker}` } });
      await lockOctober(s, { kind: "attendance" });
      const locked = (entityId: string | null, kind: "attendance" | "payroll", date: string) =>
        inTenant(s.tenant.id, () => isDateLocked(s.tenant.id, entityId, kind, date));

      expect(await locked(s.tenant.legalEntityId, "attendance", "2026-10-15")).toBe(true);
      expect(await locked(s.tenant.legalEntityId, "attendance", "2026-10-01")).toBe(true);
      expect(await locked(s.tenant.legalEntityId, "attendance", "2026-10-31")).toBe(true);
      expect(await locked(s.tenant.legalEntityId, "attendance", "2026-11-01")).toBe(false);
      expect(await locked(s.tenant.legalEntityId, "attendance", "2026-09-30")).toBe(false);
      expect(await locked(s.tenant.legalEntityId, "payroll", "2026-10-15")).toBe(false);
      expect(await locked(otherEntity.id, "attendance", "2026-10-15")).toBe(false);
      expect(await locked(null, "attendance", "2026-10-15")).toBe(true);

      // A tenant-wide lock (no entity) covers every entity.
      await lockOctober(s, { legalEntityId: null, kind: "payroll" });
      expect(await locked(otherEntity.id, "payroll", "2026-10-15")).toBe(true);

      await ownerPrisma.periodLock.updateMany({ where: { tenantId: s.tenant.id }, data: { reopenedAt: new Date(), reopenReason: "Reopened" } });
      expect(await locked(s.tenant.legalEntityId, "attendance", "2026-10-15")).toBe(false);
    });
  });

  // 4
  describe("PLT-007 a published version is never edited in place", () => {
    it("has no API path that edits or deletes a published version", async () => {
      const s = await scenario();
      const v1 = await publishVersion(s.admin, draftBody("2026-04-01", "ONE"));

      const edit = await s.admin.patch<ErrorBody>(`${POLICIES}/versions/${v1.id}`, { effectiveFrom: "2026-05-01", config: format("HACK"), changeReason: "Quietly" });
      expect(edit.status).toBe(409);
      expect(edit.body.error.message).toMatch(/published and can't be changed/);

      const discard = await s.admin.delete<ErrorBody>(`${POLICIES}/versions/${v1.id}`);
      expect(discard.status).toBe(409);

      const again = await publish(s.admin, v1.id);
      expect(again.status).toBe(409);

      const row = await ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: v1.id } });
      expect(row.config).toMatchObject({ prefix: "ONE" });
    });

    it("is enforced by the database too: the application's role cannot change or delete a published row", async () => {
      const s = await scenario();
      const v1 = await publishVersion(s.admin, draftBody("2026-04-01", "ONE"));
      await publishVersion(s.admin, draftBody("2026-11-01", "TWO"));

      const asTenant = <T>(fn: Parameters<typeof tenantTransaction<T>>[0]) => inTenant(s.tenant.id, () => tenantTransaction(fn));

      // Superseded: nothing changes at all.
      await expect(asTenant((tx) => tx.policyVersion.update({ where: { id: v1.id }, data: { effectiveTo: new Date("2026-12-31") } }))).rejects.toThrow(/superseded/i);
      await expect(asTenant((tx) => tx.policyVersion.delete({ where: { id: v1.id } }))).rejects.toThrow(/cannot be deleted/i);

      // Active: only closing it is allowed — not its config, its start date or its reason.
      const active = await ownerPrisma.policyVersion.findFirstOrThrow({ where: { tenantId: s.tenant.id, status: "active" } });
      for (const data of [{ config: format("HACK") }, { effectiveFrom: new Date("2026-12-01") }, { changeReason: "Rewritten" }]) {
        await expect(asTenant((tx) => tx.policyVersion.update({ where: { id: active.id }, data }))).rejects.toThrow(/cannot be edited/i);
      }
      await expect(asTenant((tx) => tx.policyVersion.delete({ where: { id: active.id } }))).rejects.toThrow(/cannot be deleted/i);

      // And a row cannot be created already published.
      await expect(
        asTenant((tx) =>
          tx.policyVersion.create({
            data: { tenantId: s.tenant.id, policyType: TYPE, version: 9, status: "active", effectiveFrom: new Date("2040-01-01"), config: format("X"), changeReason: "Direct", createdBy: "x" },
          }),
        ),
      ).rejects.toThrow(/created as a draft/i);
    });

    it("lets a draft be edited and discarded", async () => {
      const s = await scenario();
      const draft = await createDraft(s.admin, draftBody("2026-11-01", "DRAFT"));

      const edited = await s.admin.patch<{ item: PolicyVersionItem }>(`${POLICIES}/versions/${draft.id}`, {
        effectiveFrom: "2026-12-01",
        config: format("EDITED", { padLength: 6 }),
        changeReason: "Better prefix",
      });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.body.item).toMatchObject({ effectiveFrom: "2026-12-01", changeReason: "Better prefix", status: "draft" });
      expect(edited.body.item.config).toMatchObject({ prefix: "EDITED", padLength: 6 });

      // A draft has no authority.
      expect((await resolve(s, "2026-12-15")).source).toBe("defaults");

      const discarded = await s.admin.delete(`${POLICIES}/versions/${draft.id}`);
      expect(discarded.status, discarded.text).toBe(200);
      expect(await ownerPrisma.policyVersion.count({ where: { id: draft.id } })).toBe(0);
      expect(await ownerPrisma.auditLog.count({ where: { action: "policy.discard", recordId: draft.id } })).toBe(1);

      // Its number is free again, and so is the scope's single draft slot.
      const next = await createDraft(s.admin, draftBody("2026-11-01", "NEXT"));
      expect(next.version).toBe(1);
    });

    it("writes no audit row for an unchanged draft save", async () => {
      const s = await scenario();
      const draft = await createDraft(s.admin, draftBody("2026-11-01", "SAME"));
      const same = await s.admin.patch(`${POLICIES}/versions/${draft.id}`, { effectiveFrom: "2026-11-01", config: format("SAME"), changeReason: draft.changeReason });
      expect(same.status).toBe(200);
      expect(await ownerPrisma.auditLog.count({ where: { action: "policy.draft_update", recordId: draft.id } })).toBe(0);
    });
  });

  // 5
  describe("PLT-007 the most specific scope wins", () => {
    it("prefers a branch over its entity over the whole company", async () => {
      const s = await scenario();
      const branch = await ownerPrisma.branch.create({ data: { tenantId: s.tenant.id, legalEntityId: s.tenant.legalEntityId, name: `Branch ${s.tenant.marker}` } });
      const otherBranch = await ownerPrisma.branch.create({ data: { tenantId: s.tenant.id, legalEntityId: s.tenant.legalEntityId, name: `Other ${s.tenant.marker}` } });

      await publishVersion(s.admin, draftBody("2026-01-01", "ALL"));
      await publishVersion(s.admin, draftBody("2026-01-01", "ENT", { scopeType: "entity", scopeId: s.tenant.legalEntityId }));
      await publishVersion(s.admin, draftBody("2026-01-01", "BR", { scopeType: "branch", scopeId: branch.id }));

      const prefix = async (scope: { entityId?: string; branchId?: string }) => (await resolve(s, "2026-06-01", scope)).config.prefix;
      expect(await prefix({})).toBe("ALL");
      expect(await prefix({ entityId: "some-other-entity" })).toBe("ALL");
      expect(await prefix({ entityId: s.tenant.legalEntityId })).toBe("ENT");
      expect(await prefix({ entityId: s.tenant.legalEntityId, branchId: branch.id })).toBe("BR");
      expect(await prefix({ branchId: branch.id })).toBe("BR");
      expect(await prefix({ entityId: s.tenant.legalEntityId, branchId: otherBranch.id })).toBe("ENT");
    });

    it("falls back to the wider scope for dates before a narrower version starts", async () => {
      const s = await scenario();
      await publishVersion(s.admin, draftBody("2026-01-01", "ALL"));
      await publishVersion(s.admin, draftBody("2026-07-01", "ENT", { scopeType: "entity", scopeId: s.tenant.legalEntityId }));

      expect((await resolve(s, "2026-06-30", { entityId: s.tenant.legalEntityId })).config.prefix).toBe("ALL");
      expect((await resolve(s, "2026-07-01", { entityId: s.tenant.legalEntityId })).config.prefix).toBe("ENT");
    });

    it("numbers versions per scope", async () => {
      const s = await scenario();
      const company = await publishVersion(s.admin, draftBody("2026-01-01", "ALL"));
      const entity = await publishVersion(s.admin, draftBody("2026-01-01", "ENT", { scopeType: "entity", scopeId: s.tenant.legalEntityId }));
      expect([company.version, entity.version]).toEqual([1, 1]);
    });
  });

  // 6
  describe("PLT-007 defaults and validation", () => {
    it("resolves to the type's defaults when nothing was published", async () => {
      const s = await scenario();
      const resolved = await resolve(s, "2026-06-01");
      expect(resolved).toMatchObject({ source: "defaults", version: null, versionId: null, scopeType: null });
      expect(resolved.config).toEqual({ schemaVersion: 1, prefix: "EMP", separator: "-", padLength: 4, startAt: 1, allowManualCodes: false });

      const detail = await s.admin.get<PolicyTypeDetail>(`${POLICIES}/${TYPE}`);
      expect(detail.status).toBe(200);
      expect(detail.body.type).toMatchObject({ current: null, summary: "Codes look like EMP-0001", versionCount: 0 });
      expect(detail.body.defaults).toEqual(resolved.config);
      expect(detail.body.jsonSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(Object.keys((detail.body.jsonSchema as { properties: object }).properties)).toEqual([
        "schemaVersion",
        "prefix",
        "separator",
        "padLength",
        "startAt",
        "allowManualCodes",
      ]);
    });

    it("rejects an invalid config with the setting named and Zod's message", async () => {
      const s = await scenario();
      const cases: [Record<string, unknown>, string, RegExp][] = [
        [format("EMP", { padLength: 0 }), "config.padLength", /at least 1 digit/i],
        [format("EMP", { padLength: 2.5 }), "config.padLength", /whole number/i],
        [format("TOOLONGPREFIX"), "config.prefix", /10 characters or fewer/i],
        [format("E M"), "config.prefix", /letters and digits/i],
        [format("EMP", { separator: "ab" }), "config.separator", /single character/i],
        [format("EMP", { startAt: 0 }), "config.startAt", /at least 1/i],
        [{ ...format("EMP"), extra: true }, "config", /unrecognized key/i],
        [{ prefix: "EMP" }, "config.schemaVersion", /./],
      ];
      for (const [config, field, message] of cases) {
        const response = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-11-01", "X", { config }));
        expect(response.status, JSON.stringify(config)).toBe(400);
        expect(response.body.error.field, JSON.stringify(config)).toBe(field);
        expect(response.body.error.message, JSON.stringify(config)).toMatch(message);
      }
      expect(await ownerPrisma.policyVersion.count({ where: { tenantId: s.tenant.id } })).toBe(0);
    });

    it("rejects a missing reason, a scope the type does not allow, a bad target and an unknown type", async () => {
      const s = await scenario();
      const reasonless = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-11-01", "X", { changeReason: "" }));
      expect(reasonless.status).toBe(400);
      expect(reasonless.body.error.field).toBe("changeReason");

      const group = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-11-01", "X", { scopeType: "group", scopeId: "night-shift" }));
      expect(group.status).toBe(400);
      expect(group.body.error.field).toBe("scopeType");

      const noTarget = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-11-01", "X", { scopeType: "entity" }));
      expect(noTarget.status).toBe(400);
      expect(noTarget.body.error.field).toBe("scopeId");

      const missingEntity = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-11-01", "X", { scopeType: "entity", scopeId: "nope" }));
      expect(missingEntity.status).toBe(400);

      const wholeCompanyWithTarget = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-11-01", "X", { scopeId: "x" }));
      expect(wholeCompanyWithTarget.status).toBe(400);

      const badDate = await s.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-02-31", "X"));
      expect(badDate.status).toBe(400);
      expect(badDate.body.error.field).toBe("effectiveFrom");

      expect((await s.admin.get(`${POLICIES}/no_such_type`)).status).toBe(404);
      expect((await s.admin.post(`${POLICIES}/no_such_type/drafts`, draftBody("2026-11-01", "X"))).status).toBe(404);
    });
  });

  // 7
  describe("PLT-007 policy.publish is audited, atomically", () => {
    it("records the old and new config, the version, the dates and the reason", async () => {
      const s = await scenario();
      await publishVersion(s.admin, draftBody("2026-04-01", "OLD"));
      const v2 = await publishVersion(s.admin, draftBody("2026-11-01", "NEW", { changeReason: "Rebrand to NEW" }));

      const rows = await ownerPrisma.auditLog.findMany({ where: { tenantId: s.tenant.id, action: "policy.publish", recordId: v2.id } });
      expect(rows).toHaveLength(1);
      const [audit] = rows;
      expect(audit).toMatchObject({ actorUserId: s.adminUserId, recordType: "PolicyVersion", reason: "Rebrand to NEW" });
      const diff = audit!.diff as Record<string, { from: unknown; to: unknown }>;
      expect(diff.config).toEqual({ from: format("OLD"), to: format("NEW") });
      expect(diff.version).toEqual({ from: 1, to: 2 });
      expect(diff.effectiveFrom).toEqual({ from: "2026-04-01", to: "2026-11-01" });
      expect(diff.previousEffectiveTo).toEqual({ from: null, to: "2026-10-31" });

      // The first version is compared with the defaults it replaces.
      const first = await ownerPrisma.auditLog.findFirstOrThrow({ where: { tenantId: s.tenant.id, action: "policy.publish", NOT: { recordId: v2.id } } });
      expect((first.diff as Record<string, { from: unknown }>).config!.from).toEqual({ ...format("EMP"), allowManualCodes: false });
    });

    it("also records creating a draft", async () => {
      const s = await scenario();
      const draft = await createDraft(s.admin, draftBody("2026-11-01", "NEW"));
      const audit = await ownerPrisma.auditLog.findFirstOrThrow({ where: { action: "policy.draft_create", recordId: draft.id } });
      expect(audit.reason).toBe("Change to NEW");
      expect((audit.diff as Record<string, { to: unknown }>).config!.to).toEqual(format("NEW"));
    });

    for (const injection of ["on-insert", "at-commit"] as const satisfies readonly Injection[]) {
      it(`rolls the publish back when the audit write fails (${injection})`, async () => {
        const s = await scenario();
        const v1 = await publishVersion(s.admin, draftBody("2026-04-01", "OLD"));
        const draft = await createDraft(s.admin, draftBody("2026-11-01", "NEW"));

        await withFailingAudit(s.adminUserId, injection, async () => {
          const response = await publish(s.admin, draft.id);
          expect(response.status, response.text).toBe(500);
        });

        const [still, pending] = await Promise.all([
          ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: v1.id } }),
          ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: draft.id } }),
        ]);
        expect(still).toMatchObject({ status: "active", effectiveTo: null });
        expect(pending).toMatchObject({ status: "draft", approvedBy: null });
        expect((await resolve(s, "2026-12-01")).config.prefix).toBe("OLD");
        expect(await ownerPrisma.auditLog.count({ where: { action: "policy.publish", recordId: draft.id } })).toBe(0);

        // And once the fault is gone the same draft publishes normally.
        expect((await publish(s.admin, draft.id)).status).toBe(200);
      });
    }

    it("publishes a draft once when two requests race", async () => {
      const s = await scenario();
      await publishVersion(s.admin, draftBody("2026-04-01", "OLD"));
      const draft = await createDraft(s.admin, draftBody("2026-11-01", "NEW"));

      const statuses = (await Promise.all([publish(s.admin, draft.id), publish(s.admin, draft.id)])).map((response) => response.status).sort();
      expect(statuses).toEqual([200, 409]);
      expect(await ownerPrisma.auditLog.count({ where: { action: "policy.publish", recordId: draft.id } })).toBe(1);
    });
  });

  // 8
  describe("PLT-007 who can read and change policies", () => {
    it("lets Super Admin and HR Admin in, and keeps Manager and Employee out of every route", async () => {
      const s = await scenario();
      const draft = await createDraft(s.admin, draftBody("2026-11-01", "NEW"));

      for (const client of [s.admin, s.hr]) {
        expect((await client.get(POLICIES)).status).toBe(200);
        expect((await client.get(`${POLICIES}/${TYPE}`)).status).toBe(200);
      }
      const hrDraft = await s.hr.patch(`${POLICIES}/versions/${draft.id}`, { effectiveFrom: "2026-11-02", config: format("HR"), changeReason: "HR edit" });
      expect(hrDraft.status).toBe(200);
      expect((await publish(s.hr, draft.id)).status).toBe(200);

      for (const client of [s.manager, s.employee]) {
        const calls = [
          client.get(POLICIES),
          client.get(`${POLICIES}/${TYPE}`),
          client.post(`${POLICIES}/${TYPE}/preview`, { scopeType: "none", effectiveFrom: "2026-12-01", config: format("X") }),
          client.post(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-12-01", "X")),
          client.patch(`${POLICIES}/versions/${draft.id}`, {}),
          client.delete(`${POLICIES}/versions/${draft.id}`),
          client.post(`${POLICIES}/versions/${draft.id}/publish`),
        ];
        for (const response of await Promise.all(calls)) expect(response.status).toBe(403);
      }
      expect(await createClient(server.baseUrl).get(POLICIES).then((response) => response.status)).toBe(401);
    });

    it("keeps tenant A's policies invisible and untouchable to tenant B", async () => {
      const a = await scenario();
      const b = await scenario();
      const published = await publishVersion(a.admin, draftBody("2026-04-01", "ACME"));
      const draft = await createDraft(a.admin, draftBody("2026-11-01", "NEXT"));

      const list = await b.admin.get<{ items: { current: unknown; versionCount: number; hasDraft: boolean }[] }>(POLICIES);
      expect(list.body.items[0]).toMatchObject({ current: null, versionCount: 0, hasDraft: false });
      const detail = await b.admin.get<PolicyTypeDetail>(`${POLICIES}/${TYPE}`);
      expect(detail.body.versions).toEqual([]);

      for (const id of [published.id, draft.id]) {
        expect((await b.admin.post(`${POLICIES}/versions/${id}/publish`)).status).toBe(404);
        expect((await b.admin.patch(`${POLICIES}/versions/${id}`, { effectiveFrom: "2026-12-01", config: format("B"), changeReason: "Nope" })).status).toBe(404);
        expect((await b.admin.delete(`${POLICIES}/versions/${id}`)).status).toBe(404);
      }
      expect((await resolve(b, "2026-12-01")).source).toBe("defaults");
      expect((await ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("draft");

      // B cannot aim a draft at A's entity or branch either.
      const aim = await b.admin.post<ErrorBody>(`${POLICIES}/${TYPE}/drafts`, draftBody("2026-12-01", "B", { scopeType: "entity", scopeId: a.tenant.legalEntityId }));
      expect(aim.status).toBe(400);
    });
  });

  // 9
  describe("HRO-002 preview", () => {
    it("shows what changes against the version it replaces, and writes nothing", async () => {
      const s = await scenario();
      const v1 = await publishVersion(s.admin, draftBody("2026-04-01", "OLD"));
      const before = {
        versions: await ownerPrisma.policyVersion.count({ where: { tenantId: s.tenant.id } }),
        audit: await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id } }),
        row: JSON.stringify(await ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: v1.id } })),
      };

      const preview = await s.admin.post<PolicyPreviewResponse>(`${POLICIES}/${TYPE}/preview`, {
        scopeType: "none",
        effectiveFrom: "2099-01-01",
        config: format("NEW", { padLength: 6 }),
      });
      expect(preview.status, preview.text).toBe(200);
      expect(preview.body).toMatchObject({
        scopeLabel: "Whole company",
        effectiveFrom: "2099-01-01",
        basis: "version",
        replaces: { version: 1, effectiveFrom: "2026-04-01", closesOn: "2098-12-31" },
        retroactive: false,
        retroactiveDays: 0,
        issues: [],
        canPublish: true,
      });
      expect(preview.body.changes).toEqual([
        { field: "prefix", from: "OLD", to: "NEW" },
        { field: "padLength", from: 4, to: 6 },
      ]);

      expect({
        versions: await ownerPrisma.policyVersion.count({ where: { tenantId: s.tenant.id } }),
        audit: await ownerPrisma.auditLog.count({ where: { tenantId: s.tenant.id } }),
        row: JSON.stringify(await ownerPrisma.policyVersion.findUniqueOrThrow({ where: { id: v1.id } })),
      }).toEqual(before);
    });

    it("compares a scope's first version with the defaults, and flags a start in the past", async () => {
      const s = await scenario();
      const preview = await s.admin.post<PolicyPreviewResponse>(`${POLICIES}/${TYPE}/preview`, {
        scopeType: "entity",
        scopeId: s.tenant.legalEntityId,
        effectiveFrom: "2020-01-01",
        // The defaults, as the form submits them (spec 34 added allowManualCodes).
        config: { ...format("EMP"), allowManualCodes: false },
      });
      expect(preview.status).toBe(200);
      expect(preview.body).toMatchObject({ basis: "defaults", replaces: null, changes: [], retroactive: true, canPublish: true });
      expect(preview.body.retroactiveDays).toBeGreaterThan(2000);
      expect(preview.body.scopeLabel).toBe(`Legal entity · ${s.tenant.name}`);
    });

    it("labels a group-scoped preview with the group's code and name instead of 'removed'", async () => {
      const s = await scenario();
      const group = await ownerPrisma.employeeGroup.create({
        data: { tenantId: s.tenant.id, code: "PREVIEW-GRP", name: "Preview group", createdBy: "test" },
      });
      const preview = await s.admin.post<PolicyPreviewResponse>(`${POLICIES}/leave_rules/preview`, {
        scopeType: "group",
        scopeId: group.id,
        effectiveFrom: "2026-06-01",
        config: { schemaVersion: 1, policyName: "Leave rules", rules: [] },
      });
      expect(preview.status).toBe(200);
      expect(preview.body.scopeLabel).toBe(`Group · ${group.code} · ${group.name}`);
    });

    it("says when a version would start on the day the latest one already takes effect, and allows an earlier insertion", async () => {
      const s = await scenario();
      await publishVersion(s.admin, draftBody("2026-11-01", "ONE"));
      const sameDay = await s.admin.post<PolicyPreviewResponse>(`${POLICIES}/${TYPE}/preview`, { scopeType: "none", effectiveFrom: "2026-11-01", config: format("TWO") });
      expect(sameDay.status).toBe(200);
      expect(sameDay.body.canPublish).toBe(false);
      expect(sameDay.body.issues[0]).toMatch(/Version 1 already takes effect on 1 Nov 2026/);

      const earlier = await s.admin.post<PolicyPreviewResponse>(`${POLICIES}/${TYPE}/preview`, { scopeType: "none", effectiveFrom: "2026-10-01", config: format("TWO") });
      expect(earlier.status).toBe(200);
      expect(earlier.body.canPublish).toBe(true);
    });

    it("lists every version on the type's detail, newest first, with who made it and why", async () => {
      const s = await scenario();
      await publishVersion(s.admin, draftBody("2026-04-01", "OLD"));
      await publishVersion(s.admin, draftBody("2026-11-01", "NEW"));
      await createDraft(s.admin, draftBody("2027-01-01", "NEXT", { scopeType: "entity", scopeId: s.tenant.legalEntityId }));

      const detail = await s.admin.get<PolicyTypeDetail>(`${POLICIES}/${TYPE}`);
      expect(detail.body.versions.map((v) => [v.version, v.status, v.scopeType, v.effectiveFrom])).toEqual([
        [1, "draft", "entity", "2027-01-01"],
        [2, "active", "none", "2026-11-01"],
        [1, "superseded", "none", "2026-04-01"],
      ]);
      expect(detail.body.versions[1]).toMatchObject({ changeReason: "Change to NEW", summary: "Codes look like NEW-0001", approvedBy: expect.any(String) });
      expect(detail.body.versions[0]!.scopeLabel).toBe(`Legal entity · ${s.tenant.name}`);
      expect(detail.body.scopeOptions.entities.map((entity) => entity.id)).toContain(s.tenant.legalEntityId);
      expect(detail.body.type).toMatchObject({ hasDraft: true, versionCount: 2 });
    });
  });
});
