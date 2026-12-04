import { z } from "zod";
import { createTenantSchema, toggleTenantModuleSchema, updateTenantModuleSchema } from "@hrms/shared";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemsOf, okBody, row } from "../../openapi/common.js";
import { listTenantsQuerySchema } from "./schema.js";

const moduleParams = { id: "Tenant id", moduleCode: "A module code, e.g. `core_hr`. An unknown code is a 404." };

describeRoute({
  method: "get",
  path: "/api/tenants",
  operationId: "tenants.list",
  summary: "List tenants",
  description: "Counts and subscription status only — never a tenant's HR content.",
  tag: "tenants",
  guard: { kind: "platform" },
  request: { query: listTenantsQuerySchema },
  responses: {
    200: {
      description: "Tenants, newest first.",
      schema: itemsOf(
        row({
          id: z.string(),
          name: z.string(),
          slug: z.string(),
          status: z.string(),
          employeeCount: z.number().int(),
          activeModuleCount: z.number().int(),
          subscriptionStatus: z.string().nullable(),
          createdAt: isoTimestamp,
        }),
      ),
    },
  },
  errors: [400],
});

describeRoute({
  method: "post",
  path: "/api/tenants",
  operationId: "tenants.create",
  summary: "Create a tenant",
  description:
    "One transaction: the tenant, its module subscriptions, its default legal entity and role templates, an invited " +
    "Super Admin login backed by an employee record, and an audit row. A slug already in use is a 400.",
  tag: "tenants",
  guard: { kind: "platform" },
  request: {
    body: createTenantSchema,
    // A realistic company with two modules. The admin receives an invitation at adminEmail; nothing here is a real account.
    example: {
      name: "Acme Technologies",
      slug: "acme-technologies",
      timezone: "Asia/Kolkata",
      adminName: "Priya Mehta",
      adminEmail: "admin@example.com",
      modules: [
        { moduleCode: "core_hr", seatLimit: 100, startsAt: "2027-01-01T00:00:00.000Z", endsAt: "2027-12-31T23:59:59.000Z", graceDays: 0 },
        { moduleCode: "ess", startsAt: "2027-01-01T00:00:00.000Z", endsAt: "2027-12-31T23:59:59.000Z", graceDays: 0 },
      ],
    },
  },
  responses: {
    201: { description: "Created.", schema: z.object({ ok: z.literal(true), tenant: z.object({ id: z.string(), slug: z.string() }) }) },
  },
});

describeRoute({
  method: "get",
  path: "/api/tenants/:id",
  operationId: "tenants.get",
  summary: "Tenant detail",
  description: "Header, counts (employees, users, devices, active modules) and one row per module subscription.",
  tag: "tenants",
  guard: { kind: "platform" },
  request: { params: { id: "Tenant id" } },
  responses: {
    200: {
      description: "The tenant.",
      schema: z.object({
        tenant: row({
          id: z.string(),
          name: z.string(),
          slug: z.string(),
          status: z.string(),
          timezone: z.string(),
          createdAt: isoTimestamp,
          counts: z.object({ employees: z.number().int(), users: z.number().int(), devices: z.number().int(), activeModules: z.number().int() }),
          modules: z.array(
            row({
              moduleCode: z.string(),
              moduleName: z.string(),
              plan: z.string().nullable(),
              price: z.number().nullable(),
              billingBasis: z.string(),
              seatLimit: z.number().int().nullable(),
              seatsUsed: z.number().int(),
              startsAt: isoTimestamp,
              endsAt: isoTimestamp,
              graceDays: z.number().int(),
              storedStatus: z.string(),
              effectiveStatus: z.string(),
              graceDaysLeft: z.number().int(),
            }),
          ),
        }),
      }),
    },
  },
});

describeRoute({
  method: "patch",
  path: "/api/tenants/:id/modules/:moduleCode",
  operationId: "tenants.updateModule",
  summary: "Edit a module subscription",
  description: "Plan, price, billing basis, seat limit, dates and grace days. Status changes only through the toggle. A no-op writes no audit row.",
  tag: "tenants",
  guard: { kind: "platform" },
  request: { params: moduleParams, body: updateTenantModuleSchema },
  responses: { 200: { description: "Saved.", schema: okBody } },
});

describeRoute({
  method: "patch",
  path: "/api/tenants/:id/modules/:moduleCode/toggle",
  operationId: "tenants.toggleModule",
  summary: "Switch a module on or off",
  description: "Off is stored as `suspended`; nothing is deleted, so switching back on restores it.",
  tag: "tenants",
  guard: { kind: "platform" },
  request: { params: moduleParams, body: toggleTenantModuleSchema, fieldExamples: { enabled: true } },
  responses: { 200: { description: "Saved.", schema: okBody } },
});
