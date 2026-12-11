import express, { Router, type Request, type RequestHandler } from "express";
import { z } from "zod";
import {
  bankAccountCreateSchema,
  bankAccountUpdateSchema,
  branchCreateSchema,
  branchEditSchema,
  costCentreInputSchema,
  dependentsInputSchema,
  dottedLineEndSchema,
  dottedLineInputSchema,
  educationInputSchema,
  emergencyContactsInputSchema,
  employeeCodePreviewQuerySchema,
  employeeInputSchema,
  employeeOnboardingInputSchema,
  employeeAsOfQuerySchema,
  employeeListQuerySchema,
  employeePersonalInputSchema,
  employmentEventInputSchema,
  legalEntityInputSchema,
  OrgKind,
  orgNameSchema,
  departmentInputSchema,
  OrgUnitStatus,
  STATUTORY_ID_TYPES,
  statutoryIdInputSchema,
  type EmployeeInput,
  type StatutoryIdType,
} from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { assertDirectoryAccess } from "../../lib/access/scope.js";
import { withTenant } from "../../middleware/with-tenant.js";
import { listEmployeeAudit } from "./employee-audit.js";
import * as employeeOnboarding from "./employee-onboarding-service.js";
import * as employeeRecord from "./employee-record-service.js";
import * as employeeService from "./employee-service.js";
import * as employmentHistory from "./employment-history-service.js";
import * as orgService from "./org-service.js";
import * as orgStructure from "./org-structure-service.js";
import * as employeeImport from "./import-service.js";

export const coreHrRouter = Router();

// Every handler runs behind withTenant, which resolved the tenant from the verified token only —
// nothing here reads a tenantId from the URL, body or query.
const guard = (handler: RequestHandler): RequestHandler =>
  withTenant(handler, { module: "core_hr", permission: "org:manage" });

const parseName = (body: unknown): string => {
  const parsed = orgNameSchema.safeParse(body);
  if (!parsed.success) {
    throw new AppError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Enter a valid name");
  }
  return parsed.data.name;
};

/** Feature 47: a department body may also carry its head; a designation body never does (the key is dropped). */
const parseHead = (kind: OrgKind, body: unknown): string | null | undefined => {
  if (kind !== OrgKind.Department) return undefined;
  const parsed = departmentInputSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", typeof issue?.path[0] === "string" ? issue.path[0] : undefined);
  }
  return parsed.data.headEmployeeId;
};

const mountOrgRoutes = (path: string, kind: OrgKind): void => {
  coreHrRouter.get(
    path,
    guard(async (_req, res) => {
      res.status(200).json({ items: await orgService.listOrg(kind) });
    }),
  );

  coreHrRouter.post(
    path,
    guard(async (req, res) => {
      const item = await orgService.createOrg(
        kind,
        parseName(req.body),
        { tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId },
        parseHead(kind, req.body),
      );
      res.status(201).json({ item });
    }),
  );

  coreHrRouter.patch(
    `${path}/:id`,
    guard(async (req, res) => {
      const item = await orgService.renameOrg(
        kind,
        String(req.params.id),
        parseName(req.body),
        { tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId },
        parseHead(kind, req.body),
      );
      res.status(200).json({ item });
    }),
  );

  coreHrRouter.delete(
    `${path}/:id`,
    guard(async (req, res) => {
      await orgService.deleteOrg(kind, String(req.params.id), {
        tenantId: req.tenant!.tenantId,
        actorUserId: req.tenant!.userId,
      });
      res.status(200).json({ ok: true });
    }),
  );
};

mountOrgRoutes("/departments", OrgKind.Department);
mountOrgRoutes("/designations", OrgKind.Designation);

// ---------------------------------------------------------------------------------------------
// Legal entities, branches, cost centres (spec 24) — deactivated, never deleted
// ---------------------------------------------------------------------------------------------

const orgContext = (req: Request) => ({ tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId });

// First issue wins, and a path that names a form field travels with it so the dialog can put the
// message under the right input.
const parseBody = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

type OrgUnitHandlers<TItem, TCreate, TEdit> = {
  list: () => Promise<TItem[]>;
  create: (input: TCreate, ctx: ReturnType<typeof orgContext>) => Promise<TItem>;
  update: (id: string, input: TEdit, ctx: ReturnType<typeof orgContext>) => Promise<TItem>;
  setStatus: (id: string, status: OrgUnitStatus, ctx: ReturnType<typeof orgContext>) => Promise<TItem>;
  createSchema: z.ZodType<TCreate>;
  editSchema: z.ZodType<TEdit>;
};

const mountOrgUnitRoutes = <TItem, TCreate, TEdit>(path: string, handlers: OrgUnitHandlers<TItem, TCreate, TEdit>): void => {
  coreHrRouter.get(
    path,
    guard(async (_req, res) => {
      res.status(200).json({ items: await handlers.list() });
    }),
  );

  coreHrRouter.post(
    path,
    guard(async (req, res) => {
      const item = await handlers.create(parseBody(handlers.createSchema, req.body), orgContext(req));
      res.status(201).json({ item });
    }),
  );

  coreHrRouter.patch(
    `${path}/:id`,
    guard(async (req, res) => {
      const item = await handlers.update(String(req.params.id), parseBody(handlers.editSchema, req.body), orgContext(req));
      res.status(200).json({ item });
    }),
  );

  coreHrRouter.post(
    `${path}/:id/deactivate`,
    guard(async (req, res) => {
      const item = await handlers.setStatus(String(req.params.id), OrgUnitStatus.Inactive, orgContext(req));
      res.status(200).json({ item });
    }),
  );

  coreHrRouter.post(
    `${path}/:id/reactivate`,
    guard(async (req, res) => {
      const item = await handlers.setStatus(String(req.params.id), OrgUnitStatus.Active, orgContext(req));
      res.status(200).json({ item });
    }),
  );
};

mountOrgUnitRoutes("/legal-entities", {
  list: orgStructure.listLegalEntities,
  create: orgStructure.createLegalEntity,
  update: orgStructure.updateLegalEntity,
  setStatus: orgStructure.setLegalEntityStatus,
  createSchema: legalEntityInputSchema,
  editSchema: legalEntityInputSchema,
});

mountOrgUnitRoutes("/branches", {
  list: orgStructure.listBranches,
  create: orgStructure.createBranch,
  update: orgStructure.updateBranch,
  setStatus: orgStructure.setBranchStatus,
  createSchema: branchCreateSchema,
  editSchema: branchEditSchema,
});

mountOrgUnitRoutes("/cost-centres", {
  list: orgStructure.listCostCentres,
  create: orgStructure.createCostCentre,
  update: orgStructure.updateCostCentre,
  setStatus: orgStructure.setCostCentreStatus,
  createSchema: costCentreInputSchema,
  editSchema: costCentreInputSchema,
});

// ---------------------------------------------------------------------------------------------
// Employees
// ---------------------------------------------------------------------------------------------

const employeeGuard = (handler: RequestHandler, permission: "employee:read" | "employee:write" | "employee:export" | "employee:import"): RequestHandler =>
  withTenant(handler, { module: "core_hr", permission });

// `employee:read` at `self` is "your own record" in ESS — not this directory. A grant that reaches no one
// but the caller (the employee role's) is refused by the grant itself, not by a role check.
const readContext = (req: Request): employeeService.ReadContext => {
  const { access } = req.tenant!;
  assertDirectoryAccess(access, "employee:read");
  return { access };
};

const mutationContext = (req: Request) => ({
  tenantId: req.tenant!.tenantId,
  actorUserId: req.tenant!.userId,
  access: req.tenant!.access,
});

const parseEmployeeInput = (body: unknown): EmployeeInput => {
  const parsed = employeeInputSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

// Registered before `/employees/:id` so "options" and "managers" aren't read as ids.
coreHrRouter.get(
  "/employees/options",
  employeeGuard(async (req, res) => {
    readContext(req);
    res.status(200).json(await employeeService.listEmployeeOptions());
  }, "employee:read"),
);

coreHrRouter.get(
  "/employees/managers",
  employeeGuard(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 100) : "";
    res.status(200).json({ items: await employeeService.searchManagerOptions(q) });
  }, "employee:write"),
);

// The add form's code field (spec 34): whether a code may be typed, and the next one the ID format would issue.
coreHrRouter.get(
  "/employees/code-preview",
  employeeGuard(async (req, res) => {
    const query = parseBody(employeeCodePreviewQuerySchema, req.query);
    res.status(200).json(await employeeService.previewCode(req.tenant!.tenantId, query));
  }, "employee:write"),
);

// With `asOf` (spec 35) the directory is read-only history: placements as they stood that day, today's visibility.
coreHrRouter.get(
  "/employees",
  employeeGuard(async (req, res) => {
    const context = readContext(req);
    const query = employeeListQuerySchema.parse(req.query);
    res.status(200).json(
      query.asOf
        ? await employmentHistory.listEmployeesAsOf(query, query.asOf, await employeeService.visibleEmployeeIds(context))
        : await employeeService.listEmployees(query, context),
    );
  }, "employee:read"),
);

coreHrRouter.get(
  "/employees/export",
  employeeGuard(async (req, res) => {
    const query = employeeListQuerySchema.parse({ ...req.query, page: "1", pageSize: "100", asOf: undefined });
    const result = await employeeService.exportEmployeesCsv(query, {
      access: req.tenant!.access,
      tenantId: req.tenant!.tenantId,
      actorUserId: req.tenant!.userId,
    });
    res
      .status(200)
      .type("text/csv; charset=utf-8")
      .setHeader("Content-Disposition", `attachment; filename="employees-${new Date().toISOString().slice(0, 10)}.csv"`)
      .send(result.csv);
  }, "employee:export"),
);

// The shared ImportBatch table also stores leave batches; employee:import alone must not read them.
const assertCoreHrImport = async (id: string): Promise<void> => {
  const batch = await employeeImport.getImportBatch(id);
  if (batch.kind === "leave_opening_balance") throw new AppError(404, "NOT_FOUND", "Import batch not found");
};

coreHrRouter.post(
  "/imports",
  express.raw({ type: ["text/csv", "application/csv"], limit: "5mb" }),
  employeeGuard(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, "VALIDATION_ERROR", "Upload a CSV file with Content-Type text/csv.");
    const kind = z.enum(["employees", "employment_history"]).default("employees").parse(req.query.kind);
    const result = await employeeImport.uploadCsv(req.body, req.get("x-file-name") ?? "employees.csv", kind, {
      tenantId: req.tenant!.tenantId,
      userId: req.tenant!.userId,
    });
    res.status(201).json(result);
  }, "employee:import"),
);

coreHrRouter.get(
  "/imports/templates/:kind",
  employeeGuard(async (req, res) => {
    const kind = z.enum(["employees", "employment_history"]).parse(req.params.kind);
    const csv = await employeeImport.getImportTemplate(kind);
    res.status(200).type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="${kind}-template.csv"`).send(csv);
  }, "employee:import"),
);

coreHrRouter.get(
  "/imports/:id/preview",
  employeeGuard(async (req, res) => {
    await assertCoreHrImport(String(req.params.id));
    // 202 while the validation job is still running: poll GET /imports/:id, then ask for the preview again.
    const preview = await employeeImport.getImportPreview(String(req.params.id), req.tenant!.tenantId);
    res.status(preview.status === "validating" ? 202 : 200).json(preview);
  }, "employee:import"),
);

coreHrRouter.get(
  "/imports/:id",
  employeeGuard(async (req, res) => {
    await assertCoreHrImport(String(req.params.id));
    res.status(200).json({ item: await employeeImport.getImportBatch(String(req.params.id)) });
  }, "employee:import"),
);

coreHrRouter.post(
  "/imports/:id/commit",
  employeeGuard(async (req, res) => {
    await assertCoreHrImport(String(req.params.id));
    const input = parseBody(z.object({ mode: z.enum(["all_or_nothing", "partial"]).default("all_or_nothing") }), req.body);
    // 202: the commit runs as a background job; poll GET /imports/:id until the batch is committed or failed.
    res.status(202).json(await employeeImport.requestImportCommit(String(req.params.id), input.mode, mutationContext(req)));
  }, "employee:import"),
);

coreHrRouter.get(
  "/imports/:id/results",
  employeeGuard(async (req, res) => {
    await assertCoreHrImport(String(req.params.id));
    res.status(200).json(await employeeImport.getImportBatchResults(String(req.params.id)));
  }, "employee:import"),
);

coreHrRouter.get(
  "/imports/:id/errors.csv",
  employeeGuard(async (req, res) => {
    await assertCoreHrImport(String(req.params.id));
    const report = await employeeImport.exportImportErrorsCsv(String(req.params.id));
    res.status(200).type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="${report.fileName}"`).send(report.csv);
  }, "employee:import"),
);

coreHrRouter.get(
  "/imports/:id/reconciliation.csv",
  employeeGuard(async (req, res) => {
    await assertCoreHrImport(String(req.params.id));
    const report = await employeeImport.exportImportReconciliationCsv(String(req.params.id));
    res.status(200).type("text/csv; charset=utf-8").setHeader("Content-Disposition", `attachment; filename="${report.fileName}"`).send(report.csv);
  }, "employee:import"),
);

coreHrRouter.delete(
  "/imports/:id",
  employeeGuard(async (req, res) => {
    await assertCoreHrImport(String(req.params.id));
    res.status(200).json(await employeeImport.cancelEmployeeImport(String(req.params.id), mutationContext(req)));
  }, "employee:import"),
);

// The record, shaped for the viewer (spec 34): sections the viewer's roles do not reach are absent from the JSON.
// Unlike the directory, `employee:read` at `self` opens here — for the caller's own record, and a colleague is a 404.
coreHrRouter.get(
  "/employees/:id",
  employeeGuard(async (req, res) => {
    const item = await employeeRecord.getEmployeeDetail(String(req.params.id), mutationContext(req));
    res.status(200).json({ item });
  }, "employee:read"),
);

// Same permission and scope as reading the employee: tenant_admin/hr see anyone's trail, a manager
// only their direct and indirect reports' (listEmployeeAudit looks the employee up first, so anyone
// else is a 404).
coreHrRouter.get(
  "/employees/:id/audit",
  employeeGuard(async (req, res) => {
    res.status(200).json(await listEmployeeAudit(String(req.params.id), readContext(req)));
  }, "employee:read"),
);

coreHrRouter.post(
  "/employees",
  employeeGuard(async (req, res) => {
    const item = await employeeService.createEmployee(parseEmployeeInput(req.body), mutationContext(req));
    res.status(201).json({ item });
  }, "employee:write"),
);

// The Add Employee wizard's one submission: the employee and every section sent, in one transaction.
coreHrRouter.post(
  "/employees/onboarding",
  employeeGuard(async (req, res) => {
    const input = parseBody(employeeOnboardingInputSchema, req.body);
    const item = await employeeOnboarding.onboardEmployee(input, mutationContext(req));
    res.status(201).json({ item });
  }, "employee:write"),
);

coreHrRouter.patch(
  "/employees/:id",
  employeeGuard(async (req, res) => {
    const item = await employeeService.updateEmployee(
      String(req.params.id),
      parseEmployeeInput(req.body),
      mutationContext(req),
    );
    res.status(200).json({ item });
  }, "employee:write"),
);

// ---------------------------------------------------------------------------------------------
// Employment history and reporting lines (spec 35). Events are recorded, never edited or deleted: there is no
// PATCH or DELETE for an event. Reading follows the record (the employee's own history included).
// ---------------------------------------------------------------------------------------------

coreHrRouter.get(
  "/employees/:id/history",
  employeeGuard(async (req, res) => {
    res.status(200).json(await employmentHistory.getEmploymentHistory(String(req.params.id), req.tenant!.access));
  }, "employee:read"),
);

// One employee as they stood on `date` — what "Change job details" starts from, so a back-dated change compares
// with the values in force then, not today's.
coreHrRouter.get(
  "/employees/:id/as-of",
  employeeGuard(async (req, res) => {
    const { date } = parseBody(employeeAsOfQuerySchema, req.query);
    res.status(200).json({ item: await employmentHistory.employeeAsOf(String(req.params.id), date, req.tenant!.access) });
  }, "employee:read"),
);

coreHrRouter.post(
  "/employees/:id/events",
  employeeGuard(async (req, res) => {
    const input = parseBody(employmentEventInputSchema, req.body);
    res.status(201).json(await employmentHistory.recordEmploymentEvent(String(req.params.id), input, mutationContext(req)));
  }, "employee:write"),
);

coreHrRouter.post(
  "/employees/:id/dotted-lines",
  employeeGuard(async (req, res) => {
    const input = parseBody(dottedLineInputSchema, req.body);
    res.status(201).json({ item: await employmentHistory.addDottedLine(String(req.params.id), input, mutationContext(req)) });
  }, "employee:write"),
);

coreHrRouter.post(
  "/employees/:id/dotted-lines/:lineId/end",
  employeeGuard(async (req, res) => {
    const input = parseBody(dottedLineEndSchema, req.body);
    const item = await employmentHistory.endDottedLine(String(req.params.id), String(req.params.lineId), input, mutationContext(req));
    res.status(200).json({ item });
  }, "employee:write"),
);

// ---------------------------------------------------------------------------------------------
// Record sections (spec 34) — each saves on its own, with its own audit row; an unchanged save writes nothing.
// Every one answers with the whole record as the caller may now see it.
// ---------------------------------------------------------------------------------------------

coreHrRouter.put(
  "/employees/:id/personal",
  employeeGuard(async (req, res) => {
    const input = parseBody(employeePersonalInputSchema, req.body);
    res.status(200).json({ item: await employeeRecord.updatePersonal(String(req.params.id), input, mutationContext(req)) });
  }, "employee:write"),
);

coreHrRouter.put(
  "/employees/:id/education",
  employeeGuard(async (req, res) => {
    const input = parseBody(educationInputSchema, req.body);
    res.status(200).json({ item: await employeeRecord.replaceEducation(String(req.params.id), input, mutationContext(req)) });
  }, "employee:write"),
);

coreHrRouter.put(
  "/employees/:id/emergency-contacts",
  employeeGuard(async (req, res) => {
    const input = parseBody(emergencyContactsInputSchema, req.body);
    res.status(200).json({ item: await employeeRecord.replaceEmergencyContacts(String(req.params.id), input, mutationContext(req)) });
  }, "employee:write"),
);

// The protected sections are guarded by `employee:read` (the record must be visible) and then by their own field
// permission inside the service, which refuses with a 403 and a `sensitive.denied` audit row (spec 27).
coreHrRouter.put(
  "/employees/:id/dependents",
  employeeGuard(async (req, res) => {
    const input = parseBody(dependentsInputSchema, req.body);
    res.status(200).json({ item: await employeeRecord.replaceDependents(String(req.params.id), input, mutationContext(req)) });
  }, "employee:read"),
);

coreHrRouter.post(
  "/employees/:id/bank-accounts",
  employeeGuard(async (req, res) => {
    const input = parseBody(bankAccountCreateSchema, req.body);
    res.status(201).json({ item: await employeeRecord.createBankAccount(String(req.params.id), input, mutationContext(req)) });
  }, "employee:read"),
);

coreHrRouter.patch(
  "/employees/:id/bank-accounts/:accountId",
  employeeGuard(async (req, res) => {
    const input = parseBody(bankAccountUpdateSchema, req.body);
    const item = await employeeRecord.updateBankAccount(String(req.params.id), String(req.params.accountId), input, mutationContext(req));
    res.status(200).json({ item });
  }, "employee:read"),
);

const isStatutoryIdType = (value: string): value is StatutoryIdType => (STATUTORY_ID_TYPES as readonly string[]).includes(value);

coreHrRouter.put(
  "/employees/:id/statutory-ids/:type",
  employeeGuard(async (req, res) => {
    const type = String(req.params.type);
    if (!isStatutoryIdType(type)) throw new AppError(404, "NOT_FOUND", "Unknown identifier type");
    const input = parseBody(statutoryIdInputSchema, req.body);
    res.status(200).json({ item: await employeeRecord.saveStatutoryId(String(req.params.id), type, input, mutationContext(req)) });
  }, "employee:read"),
);
