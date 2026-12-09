// Bulk shift assignment (spec 49 §12, `roster:assign`). Two ways to choose people: a filter (legal entity, branch, department,
// designation, or named employees) or a CSV of employee codes with a shift code (or a rotation name) per row. Both use the
// same two steps:
//   * PREVIEW reads only. It lists every employee: the schedule on the start date, the proposed target, what gets ended,
//     conflicts and errors, and a fingerprint of the whole picture.
//   * CONFIRM recomputes the preview inside its transaction, refuses a stale fingerprint, refuses while any row is a conflict
//     or an error, and otherwise applies every row in ONE transaction, with one batch audit row and one `roster.changed` event.
// A filter means "the employees in this branch today": nothing here follows future joiners automatically.
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { CSV_BOM, csvRow } from "../../lib/csv.js";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { protectedEmployeesBeyondAuthority } from "../../lib/access/target-protection.js";
import { lockRoleAdministration } from "../../lib/access/role-guards.js";
import { parseImportCsv } from "../core-hr/import-csv.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { planAssignment, type AssignmentPlan, type ExistingAssignment } from "./assignment-plan.js";
import { OPEN_END, assertNotLocked, entitiesForEmployeeRange, formatDay, isoOf, tenantToday, type ShiftContext } from "./common.js";
import { applyPlannedAssignment, existingFor, type PlannedAssignment } from "./assignment-service.js";
import { scheduleForRange } from "./schedule-loader.js";
import { publishRosterChanged, ROSTER_EVENT_LIST_LIMIT } from "./roster-events.js";
import { addIsoDays } from "./zoned-time.js";

export const BULK_MAX_ROWS = 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type BulkRowStatus = "ready" | "warning" | "conflict" | "error";

export type BulkPreviewRow = {
  rowNumber: number | null;
  employeeId: string | null;
  employeeCode: string | null;
  employeeName: string | null;
  /** What the employee works on the start date before this change. */
  currentLabel: string;
  proposedLabel: string | null;
  /** Assignments this change ends (the day before the new start). */
  closesAssignmentIds: string[];
  status: BulkRowStatus;
  messages: string[];
};

export type BulkPreview = {
  effectiveFrom: string;
  effectiveTo: string | null;
  total: number;
  counts: Record<BulkRowStatus, number>;
  canConfirm: boolean;
  fingerprint: string;
  rows: BulkPreviewRow[];
};

export const filterBody = z.object({
  legalEntityId: z.string().trim().min(1).optional(),
  branchId: z.string().trim().min(1).optional(),
  departmentId: z.string().trim().min(1).optional(),
  designationId: z.string().trim().min(1).optional(),
  employeeIds: z.array(z.string().trim().min(1)).max(BULK_MAX_ROWS).optional(),
});

export const filterRequest = z
  .object({
    filter: filterBody,
    shiftId: z.string().trim().min(1).nullable().optional(),
    rotationPatternId: z.string().trim().min(1).nullable().optional(),
    effectiveFrom: z.string().regex(DAY, "Enter a valid start date"),
    effectiveTo: z.string().regex(DAY, "Enter a valid end date").nullable().optional(),
    reason: z.string().trim().max(300).optional(),
    fingerprint: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    if (Boolean(value.shiftId) === Boolean(value.rotationPatternId)) {
      ctx.addIssue({ code: "custom", path: ["shiftId"], message: "Choose one shift or one rotation" });
    }
    const f = value.filter;
    if (!f.legalEntityId && !f.branchId && !f.departmentId && !f.designationId && !(f.employeeIds && f.employeeIds.length > 0)) {
      ctx.addIssue({ code: "custom", path: ["filter"], message: "Choose at least one filter, or name the employees" });
    }
  });

export type CsvRequest = { effectiveFrom: string; effectiveTo: string | null; reason: string | null; fingerprint: string | null };

export type CsvLine = { rowNumber: number; employeeCode: string; shiftCode: string | null; rotationName: string | null };

type Target = { shiftId: string | null; rotationPatternId: string | null };
type Filter = z.infer<typeof filterBody>;

/** The database as a bulk run reads it: the tenant-scoped client, or a transaction of it. */
type Db = TenantTransactionClient;

type Mode = { kind: "filter"; filter: Filter; target: Target } | { kind: "csv"; lines: CsvLine[] };

type Candidate = {
  rowNumber: number | null;
  requestedCode: string | null;
  /** The employee the row is about, when one was found in scope. */
  employeeId: string | null;
  /** A problem already known for the row (a missing code, a duplicate, out of scope). */
  preError: string | null;
};

type Row = BulkPreviewRow & { target: Target | null; plan: AssignmentPlan | null; legalEntityId: string | null; branchId: string | null };

const badRequest = (message: string, field?: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

const checkDates = (from: string, to: string | null): void => {
  if (!DAY.test(from)) throw badRequest("Enter a valid start date", "effectiveFrom");
  if (to !== null && (!DAY.test(to) || to < from)) throw badRequest("The end date cannot be before the start date", "effectiveTo");
};

const fingerprintOf = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);

const RANK: Record<BulkRowStatus, number> = { ready: 0, warning: 1, conflict: 2, error: 3 };

/** The rows of a CSV: `employee_code`, and `shift_code` or `rotation_name`. Header names are matched loosely (case, spaces). */
export const parseBulkCsv = (buffer: Buffer): CsvLine[] => {
  const document = parseImportCsv(buffer);
  const normalise = (key: string) => key.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const headers = document.headers.map(normalise);
  if (!headers.includes("employee_code")) throw badRequest("The CSV needs an employee_code column. Download the template to start.");
  if (!headers.includes("shift_code") && !headers.includes("rotation_name")) {
    throw badRequest("The CSV needs a shift_code column (or rotation_name). Download the template to start.");
  }
  if (document.rows.length > BULK_MAX_ROWS) throw badRequest(`A CSV can assign at most ${BULK_MAX_ROWS} employees at a time.`);
  return document.rows.map((row) => {
    const value = (name: string): string | null => {
      const key = Object.keys(row.values).find((candidate) => normalise(candidate) === name);
      const text = key ? (row.values[key] ?? "").trim() : "";
      return text === "" ? null : text;
    };
    return {
      rowNumber: row.rowNumber,
      employeeCode: value("employee_code") ?? "",
      shiftCode: value("shift_code")?.toUpperCase() ?? null,
      rotationName: value("rotation_name"),
    };
  });
};

/** Who is a candidate, in order. A filter takes the matching employees in scope; a CSV takes its lines. */
/**
 * `excluded` are employees the actor may not change at all (PLT-004 protected administrators beyond their authority). They
 * are treated exactly like employees outside the actor's scope: not candidates, and a named one is a row error.
 */
const candidatesFor = async (db: Db, ctx: ShiftContext, mode: Mode, visible: string[] | null, excluded: ReadonlySet<string>): Promise<Candidate[]> => {
  if (mode.kind === "filter") {
    const { filter } = mode;
    const employees = await db.employee.findMany({
      where: {
        status: { not: "exited" },
        ...(filter.legalEntityId ? { legalEntityId: filter.legalEntityId } : {}),
        ...(filter.branchId ? { branchId: filter.branchId } : {}),
        ...(filter.departmentId ? { departmentId: filter.departmentId } : {}),
        ...(filter.designationId ? { designationId: filter.designationId } : {}),
        // Each id constraint is its own clause: the selection, the actor's scope and the exclusions all apply together.
        AND: [
          ...(filter.employeeIds && filter.employeeIds.length > 0 ? [{ id: { in: filter.employeeIds } }] : []),
          ...(visible === null ? [] : [{ id: { in: visible } }]),
          ...(excluded.size > 0 ? [{ id: { notIn: [...excluded] } }] : []),
        ],
      },
      select: { id: true },
      orderBy: { code: "asc" },
      take: BULK_MAX_ROWS + 1,
    });
    if (employees.length > BULK_MAX_ROWS) throw badRequest(`This selection has more than ${BULK_MAX_ROWS} employees. Narrow the filter and try again.`);
    const found = new Set(employees.map((employee) => employee.id));
    const named = (filter.employeeIds ?? []).filter((id) => !found.has(id));
    return [
      ...employees.map((employee) => ({ rowNumber: null, requestedCode: null, employeeId: employee.id, preError: null })),
      ...named.map((id) => ({ rowNumber: null, requestedCode: id, employeeId: null, preError: "No employee matches this id, or it is outside your scope" })),
    ];
  }

  const codes = [...new Set(mode.lines.map((line) => line.employeeCode).filter((code) => code !== ""))];
  const found = codes.length > 0 ? await db.employee.findMany({ where: { code: { in: codes }, status: { not: "exited" } }, select: { id: true, code: true } }) : [];
  const byCode = new Map(found.map((employee) => [employee.code, employee.id]));
  const seen = new Set<string>();
  return mode.lines.map((line) => {
    const base = { rowNumber: line.rowNumber, requestedCode: line.employeeCode || null };
    if (!line.employeeCode) return { ...base, employeeId: null, preError: "Employee code is empty" };
    if (seen.has(line.employeeCode)) return { ...base, employeeId: null, preError: "This employee appears more than once in the file" };
    seen.add(line.employeeCode);
    const employeeId = byCode.get(line.employeeCode) ?? null;
    if (!employeeId || (visible !== null && !visible.includes(employeeId)) || excluded.has(employeeId)) {
      return { ...base, employeeId: null, preError: "No employee with this code in your scope" };
    }
    return { ...base, employeeId, preError: null };
  });
};

/**
 * The whole picture for a run, read only. Nothing is written here: it is the same computation CONFIRM repeats, so a
 * preview the user saw and a confirm they send agree, or the fingerprint says they do not.
 */
const buildPreview = async (
  db: Db,
  ctx: ShiftContext,
  request: { from: string; to: string | null; reason: string | null; mode: Mode },
): Promise<{ rows: Row[]; preview: BulkPreview }> => {
  checkDates(request.from, request.to);
  const { mode } = request;
  const visible = await resolveVisibleEmployeeIds(ctx.access, "roster:assign");
  // PLT-004: a protected administrator's roster is changed by a bulk run only with authority over them, decided per target
  // here and again at confirm (which takes the role-administration lock first).
  const excluded = await protectedEmployeesBeyondAuthority(db, ctx.actorUserId, "change the roster of");
  const candidates = await candidatesFor(db, ctx, mode, visible, excluded);

  // Targets: one lookup for the whole run.
  const shiftByCode = new Map<string, { id: string; code: string; name: string; status: string }>();
  const patternByName = new Map<string, { id: string; name: string; status: string }>();
  if (mode.kind === "csv") {
    const codes = [...new Set(mode.lines.map((line) => line.shiftCode).filter((code): code is string => code !== null))];
    const names = [...new Set(mode.lines.map((line) => line.rotationName).filter((name): name is string => name !== null))];
    if (codes.length > 0) for (const shift of await db.shift.findMany({ where: { code: { in: codes } }, select: { id: true, code: true, name: true, status: true } })) shiftByCode.set(shift.code, shift);
    if (names.length > 0) for (const pattern of await db.rotationPattern.findMany({ where: { name: { in: names } }, select: { id: true, name: true, status: true } })) patternByName.set(pattern.name, pattern);
  }
  const filterLabel = await (async (): Promise<string | null> => {
    if (mode.kind !== "filter") return null;
    if (mode.target.shiftId) {
      const shift = await db.shift.findUnique({ where: { id: mode.target.shiftId }, select: { code: true, name: true } });
      return shift ? `${shift.code} · ${shift.name}` : null;
    }
    if (mode.target.rotationPatternId) {
      const pattern = await db.rotationPattern.findUnique({ where: { id: mode.target.rotationPatternId }, select: { name: true } });
      return pattern ? `Rotation · ${pattern.name}` : null;
    }
    return null;
  })();

  /** The target a candidate's row asks for, or the problem with it. */
  const targetOf = (candidate: Candidate, line: CsvLine | undefined): { target: Target | null; label: string | null; error: string | null } => {
    if (mode.kind === "filter") return { target: mode.target, label: filterLabel, error: null };
    if (!line) return { target: null, label: null, error: "Missing row" };
    if (line.shiftCode && line.rotationName) return { target: null, label: null, error: "Give a shift code or a rotation name on this row, not both" };
    if (line.shiftCode) {
      const shift = shiftByCode.get(line.shiftCode);
      if (!shift) return { target: null, label: null, error: `Unknown shift code ${line.shiftCode}` };
      if (shift.status !== "active") return { target: null, label: null, error: `Shift ${shift.code} is inactive` };
      return { target: { shiftId: shift.id, rotationPatternId: null }, label: `${shift.code} · ${shift.name}`, error: null };
    }
    if (line.rotationName) {
      const pattern = patternByName.get(line.rotationName);
      if (!pattern) return { target: null, label: null, error: `Unknown rotation ${line.rotationName}` };
      if (pattern.status !== "published") return { target: null, label: null, error: `Rotation ${pattern.name} is still a draft` };
      return { target: { shiftId: null, rotationPatternId: pattern.id }, label: `Rotation · ${pattern.name}`, error: null };
    }
    return { target: null, label: null, error: "Give a shift code or a rotation name on this row" };
  };

  // Shared reads for every employee in the run.
  const employeeIds = [...new Set(candidates.flatMap((candidate) => (candidate.employeeId ? [candidate.employeeId] : [])))];
  const [schedules, employees, existing, locks] = await Promise.all([
    employeeIds.length > 0 ? scheduleForRange(employeeIds, request.from, request.from, db) : Promise.resolve(new Map()),
    employeeIds.length > 0 ? db.employee.findMany({ where: { id: { in: employeeIds } }, select: { id: true, code: true, name: true, legalEntityId: true, branchId: true } }) : Promise.resolve([]),
    Promise.all(employeeIds.map(async (id) => [id, await existingFor(db, id)] as const)),
    db.periodLock.findMany({ where: { tenantId: ctx.tenantId, reopenedAt: null, periodEnd: { gte: new Date(`${request.from}T00:00:00.000Z`) } }, orderBy: { periodStart: "asc" } }),
  ]);
  const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
  const existingById = new Map<string, ExistingAssignment[]>(existing);

  const rows: Row[] = candidates.map((candidate, index) => {
    // A CSV's candidates are built one per line, in order, so the line of a candidate is the line at the same index.
    const line = mode.kind === "csv" ? mode.lines[index] : undefined;
    const employee = candidate.employeeId ? employeeById.get(candidate.employeeId) : undefined;
    const messages: string[] = [];
    let status: BulkRowStatus = "ready";
    const raise = (next: BulkRowStatus, message: string) => {
      messages.push(message);
      if (RANK[next] > RANK[status]) status = next;
    };
    const blank = (code: string | null): Row => ({
      rowNumber: candidate.rowNumber,
      employeeId: null,
      employeeCode: code,
      employeeName: null,
      currentLabel: "—",
      proposedLabel: null,
      closesAssignmentIds: [],
      status: "error",
      messages: [candidate.preError ?? "No employee matches this row"],
      target: null,
      plan: null,
      legalEntityId: null,
      branchId: null,
    });
    if (!employee) return blank(candidate.requestedCode);

    const targetInfo = targetOf(candidate, line);
    if (candidate.preError) raise("error", candidate.preError);
    if (targetInfo.error) raise("error", targetInfo.error);

    const schedule = schedules.get(employee.id)?.[0];
    const currentLabel = !schedule
      ? "—"
      : schedule.shift
        ? `${schedule.shift.code} · ${schedule.shift.name}${schedule.source === "default" ? " (default)" : ""}`
        : schedule.status === "off"
          ? "Off"
          : "Not scheduled";

    let plan: AssignmentPlan | null = null;
    if (targetInfo.target && !targetInfo.error) {
      plan = planAssignment(existingById.get(employee.id) ?? [], request.from, request.to);
      for (const conflict of plan.conflicts) raise("conflict", conflict.reason);
      if (plan.closes.length > 0) raise("warning", `Ends the current assignment on ${formatDay(addIsoDays(request.from, -1))}`);
      const lock = locks.find(
        (period) =>
          (period.legalEntityId === null || period.legalEntityId === employee.legalEntityId) &&
          (isoOf(period.periodStart) ?? "") <= (request.to ?? OPEN_END) &&
          (isoOf(period.periodEnd) ?? "") >= request.from,
      );
      if (lock) {
        raise("error", `Falls in the locked ${lock.kind} period ${formatDay(isoOf(lock.periodStart) ?? "")} – ${formatDay(isoOf(lock.periodEnd) ?? "")}`);
      }
    }

    return {
      rowNumber: candidate.rowNumber,
      employeeId: employee.id,
      employeeCode: employee.code,
      employeeName: employee.name,
      currentLabel,
      proposedLabel: targetInfo.label,
      closesAssignmentIds: plan?.closes.map((close) => close.id) ?? [],
      status,
      messages,
      target: targetInfo.target,
      plan,
      legalEntityId: employee.legalEntityId,
      branchId: employee.branchId,
    };
  });

  const counts: Record<BulkRowStatus, number> = { ready: 0, warning: 0, conflict: 0, error: 0 };
  for (const row of rows) counts[row.status] += 1;

  const shape = rows.map((row) => [row.rowNumber, row.employeeId, row.employeeCode, row.currentLabel, row.proposedLabel, row.target, row.closesAssignmentIds, row.status, row.messages]);
  const fingerprint = fingerprintOf({ from: request.from, to: request.to, shape });

  return {
    rows,
    preview: {
      effectiveFrom: request.from,
      effectiveTo: request.to,
      total: rows.length,
      counts,
      canConfirm: rows.length > 0 && counts.conflict === 0 && counts.error === 0,
      fingerprint,
      rows: rows.map((row) => ({
        rowNumber: row.rowNumber,
        employeeId: row.employeeId,
        employeeCode: row.employeeCode,
        employeeName: row.employeeName,
        currentLabel: row.currentLabel,
        proposedLabel: row.proposedLabel,
        closesAssignmentIds: row.closesAssignmentIds,
        status: row.status,
        messages: row.messages,
      })),
    },
  };
};

const parseFilterBody = (body: unknown) => {
  const parsed = filterRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw badRequest(issue?.message ?? "Check the selection and try again", typeof issue?.path[0] === "string" ? issue.path[0] : undefined);
  }
  return parsed.data;
};

const targetExists = async (db: Db, target: Target): Promise<void> => {
  if (target.shiftId && !(await db.shift.findUnique({ where: { id: target.shiftId }, select: { id: true } }))) {
    throw new AppError(404, "NOT_FOUND", "Shift not found", "shiftId");
  }
  if (target.rotationPatternId && !(await db.rotationPattern.findUnique({ where: { id: target.rotationPatternId }, select: { id: true } }))) {
    throw new AppError(404, "NOT_FOUND", "Rotation pattern not found", "rotationPatternId");
  }
};

/** Read-only preview of a filter selection. Writes nothing. */
export const previewFilterAssignment = async (ctx: ShiftContext, body: unknown): Promise<BulkPreview> => {
  const input = parseFilterBody(body);
  const target: Target = { shiftId: input.shiftId ?? null, rotationPatternId: input.rotationPatternId ?? null };
  await targetExists(tenantPrisma, target);
  const { preview } = await buildPreview(tenantPrisma, ctx, {
    from: input.effectiveFrom,
    to: input.effectiveTo ?? null,
    reason: input.reason ?? null,
    mode: { kind: "filter", filter: input.filter, target },
  });
  return preview;
};

/** Read-only preview of an uploaded CSV. Writes nothing. */
export const previewCsvAssignment = async (ctx: ShiftContext, buffer: Buffer, request: CsvRequest): Promise<BulkPreview> => {
  const lines = parseBulkCsv(buffer);
  const { preview } = await buildPreview(tenantPrisma, ctx, { from: request.effectiveFrom, to: request.effectiveTo, reason: request.reason, mode: { kind: "csv", lines } });
  return preview;
};

/** Applies a previewed run: the same computation, a fingerprint check, no conflicts or errors, one transaction. */
const runConfirm = async (
  ctx: ShiftContext,
  request: { from: string; to: string | null; reason: string | null; fingerprint: string | null; mode: Mode },
): Promise<{ batchId: string; applied: number }> =>
  tenantTransaction(async (tx) => {
    // Authority over protected administrators is read under the role-administration lock (Fix 09), as for every role write.
    await lockRoleAdministration(tx, ctx.tenantId);
    if (request.mode.kind === "filter") await targetExists(tx, request.mode.target);
    const { rows, preview } = await buildPreview(tx, ctx, request);
    if (preview.total === 0) throw badRequest("Nothing to assign: the selection has no employees.");
    if (request.fingerprint !== preview.fingerprint) {
      throw new AppError(409, "CONFLICT", "The roster changed since this preview was made. Preview again before confirming.", undefined, { stale: true });
    }
    const blocked = preview.counts.conflict + preview.counts.error;
    if (blocked > 0) {
      throw new AppError(409, "CONFLICT", `${blocked} row${blocked === 1 ? "" : "s"} cannot be applied yet. Fix or remove ${blocked === 1 ? "it" : "them"} and preview again.`, undefined, {
        counts: preview.counts,
      });
    }

    const batchId = randomUUID();
    const applicable = rows.filter((row): row is Row & { employeeId: string; plan: AssignmentPlan; legalEntityId: string } =>
      row.employeeId !== null && row.plan !== null && row.legalEntityId !== null && row.target !== null,
    );
    const changedEmployees: string[] = [];
    const changedBranches = new Set<string>();
    let everyBranch = false;
    let closed = 0;
    for (const row of applicable) {
      await assertNotLocked(tx, ctx.tenantId,
        await entitiesForEmployeeRange(tx, row.employeeId, request.from, request.to ?? OPEN_END),
        request.from, request.to ?? OPEN_END, "A bulk shift assignment", "from");
      const planned: PlannedAssignment = {
        employeeId: row.employeeId,
        legalEntityId: row.legalEntityId,
        branchId: row.branchId,
        shiftId: row.target?.shiftId ?? null,
        rotationPatternId: row.target?.rotationPatternId ?? null,
        from: request.from,
        to: request.to,
        reason: request.reason,
        batchId,
      };
      await applyPlannedAssignment(tx, ctx, planned, row.plan, { audit: false, publish: false });
      closed += row.plan.closes.length;
      changedEmployees.push(row.employeeId);
      if (row.branchId) changedBranches.add(row.branchId);
      else everyBranch = true;
    }

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "roster.assignment.bulk",
      recordType: "ShiftAssignmentBatch",
      recordId: batchId,
      reason: request.reason ?? undefined,
      diff: {
        source: { from: null, to: request.mode.kind },
        employees: { from: null, to: applicable.length },
        effectiveFrom: { from: null, to: request.from },
        effectiveTo: { from: null, to: request.to },
        closedAssignments: { from: null, to: closed },
      },
    });

    await publishRosterChanged(tx, ctx.tenantId, {
      changeType: "assignment_changed",
      from: request.from,
      to: request.to,
      today: await tenantToday(tx, ctx.tenantId),
      employeeIds: changedEmployees,
      branchIds: everyBranch || changedBranches.size > ROSTER_EVENT_LIST_LIMIT ? null : [...changedBranches],
    });
    return { batchId, applied: applicable.length };
  });

export const confirmFilterAssignment = async (ctx: ShiftContext, body: unknown): Promise<{ batchId: string; applied: number }> => {
  const input = parseFilterBody(body);
  const target: Target = { shiftId: input.shiftId ?? null, rotationPatternId: input.rotationPatternId ?? null };
  return runConfirm(ctx, {
    from: input.effectiveFrom,
    to: input.effectiveTo ?? null,
    reason: input.reason ?? null,
    fingerprint: input.fingerprint ?? null,
    mode: { kind: "filter", filter: input.filter, target },
  });
};

export const confirmCsvAssignment = async (ctx: ShiftContext, buffer: Buffer, request: CsvRequest): Promise<{ batchId: string; applied: number }> =>
  runConfirm(ctx, {
    from: request.effectiveFrom,
    to: request.effectiveTo,
    reason: request.reason,
    fingerprint: request.fingerprint,
    mode: { kind: "csv", lines: parseBulkCsv(buffer) },
  });

/** The CSV template: the header and two illustrative rows. The codes in it are examples, not data. */
export const bulkTemplateCsv = (): string =>
  CSV_BOM + csvRow(["employee_code", "shift_code", "rotation_name"]) + csvRow(["E-1001", "MORNING", ""]) + csvRow(["E-1002", "", "5 on 5 off"]);
