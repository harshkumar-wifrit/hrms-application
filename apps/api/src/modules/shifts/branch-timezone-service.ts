// Branch timezones (spec 49 §14, `shift:manage`): attendance dates and shift times use the branch's IANA zone; a branch
// with none uses the tenant's. A change takes effect from a date (today or later — never backdated), and the zone before
// it is kept as a closed period in `timezoneHistory`, so a past day is always read in the zone that applied to it. Other
// application dates keep following the tenant's timezone (decisions D-49).
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { addIsoDays, isValidIanaZone, parseZoneHistory, type ZonePeriod } from "./zoned-time.js";
import { EARLIEST_DATE, OPEN_END, assertNotLocked, isoOf, tenantToday, type ShiftContext } from "./common.js";
import { publishRosterChanged } from "./roster-events.js";

export const branchTimezoneBody = z.object({
  /** An IANA zone such as `Asia/Dubai`; null = use the tenant's timezone. */
  timezone: z.string().trim().min(1).max(60).nullable(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date"),
});

export type BranchTimezoneItem = {
  id: string;
  name: string;
  code: string | null;
  legalEntityName: string;
  /** The zone from `timezoneFrom` on; null = the tenant's. */
  timezone: string | null;
  timezoneFrom: string | null;
  /** The zone in force today; null = the tenant's. */
  today: string | null;
  history: ZonePeriod[];
};

type BranchRow = {
  id: string;
  name: string;
  code: string | null;
  timezone: string | null;
  timezoneFrom: Date | null;
  timezoneHistory: unknown;
  legalEntity: { name: string };
};

const toItem = (row: BranchRow, today: string): BranchTimezoneItem => {
  const history = parseZoneHistory(row.timezoneHistory);
  const from = isoOf(row.timezoneFrom);
  const inHistory = history.find((period) => period.from <= today && today <= period.to);
  const current = inHistory ? inHistory.timezone : from === null || today >= from ? row.timezone : null;
  return { id: row.id, name: row.name, code: row.code, legalEntityName: row.legalEntity.name, timezone: row.timezone, timezoneFrom: from, today: current, history };
};

const select = { id: true, name: true, code: true, timezone: true, timezoneFrom: true, timezoneHistory: true, legalEntity: { select: { name: true } } } as const;

export const listBranchTimezones = async (ctx: ShiftContext): Promise<{ tenantTimezone: string; today: string; items: BranchTimezoneItem[] }> => {
  const tenant = await tenantPrisma.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { timezone: true } });
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const rows = await tenantPrisma.branch.findMany({ select, orderBy: { name: "asc" } });
  return { tenantTimezone: tenant.timezone, today, items: rows.map((row) => toItem(row, today)) };
};

export const setBranchTimezone = async (ctx: ShiftContext, branchId: string, body: unknown): Promise<BranchTimezoneItem> => {
  const parsed = branchTimezoneBody.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the timezone and try again", field);
  }
  const input = parsed.data;
  if (input.timezone !== null && !isValidIanaZone(input.timezone)) {
    throw new AppError(400, "VALIDATION_ERROR", "Choose a timezone from the list (for example Asia/Dubai)", "timezone");
  }

  await tenantTransaction(async (tx) => {
    const branch = await tx.branch.findUnique({ where: { id: branchId }, select: { ...select, legalEntityId: true } });
    if (!branch) throw new AppError(404, "NOT_FOUND", "Branch not found");
    const today = await tenantToday(tx, ctx.tenantId);
    if (input.effectiveFrom < today) {
      throw new AppError(400, "VALIDATION_ERROR", "A timezone change starts today or later. Past attendance keeps the zone it was recorded in.", "effectiveFrom");
    }
    const currentFrom = isoOf(branch.timezoneFrom);
    if (currentFrom !== null && input.effectiveFrom <= currentFrom) {
      throw new AppError(409, "CONFLICT", `The current timezone starts on ${currentFrom}. Choose a later date.`, "effectiveFrom");
    }
    if ((branch.timezone ?? null) === input.timezone) {
      throw new AppError(409, "CONFLICT", "The branch already uses this timezone", "timezone");
    }
    await assertNotLocked(tx, ctx.tenantId, [branch.legalEntityId], input.effectiveFrom, OPEN_END, "A branch timezone change", "effectiveFrom");

    // The zone that applied until now becomes a closed period ending the day before.
    const history = parseZoneHistory(branch.timezoneHistory);
    const closedFrom = currentFrom ?? EARLIEST_DATE;
    const closedTo = addIsoDays(input.effectiveFrom, -1);
    if (closedFrom <= closedTo) history.push({ timezone: branch.timezone, from: closedFrom, to: closedTo });

    await tx.branch.update({
      where: { id: branchId },
      data: { timezone: input.timezone, timezoneFrom: new Date(`${input.effectiveFrom}T00:00:00.000Z`), timezoneHistory: history },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "branch.timezone.set",
      recordType: "Branch",
      recordId: branchId,
      diff: { timezone: { from: branch.timezone, to: input.timezone }, effectiveFrom: { from: currentFrom, to: input.effectiveFrom } },
    });
    await publishRosterChanged(tx, ctx.tenantId, { changeType: "timezone_changed", from: input.effectiveFrom, to: null, today, branchIds: [branchId] });
  });

  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const row = await tenantPrisma.branch.findUniqueOrThrow({ where: { id: branchId }, select });
  return toItem(row, today);
};
