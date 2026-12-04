// Pre-joining access (spec 46). Whether a signed-in employee may use the product, derived from two facts:
//   - their `join` event (spec 35) — the authoritative joining date. `Employee.joinedAt` is NOT read here: it is an
//     editable column that can drift from the event (decision 46-2);
//   - their `EmployeeJoining` row, opened when they were added with a joining date after today.
// A joiner whose date is still ahead is `pre_joining`; one whose date has come but whose joining HR has not confirmed is
// `awaiting_confirmation` (so an unconfirmed joiner never slips into full access on day one); a cancelled joining is
// `cancelled`. Every other state is `full` — including every employee who never went through a joining.
//
// The gate (`withTenant` / `withTenantSession`) refuses every route not marked `preJoining: "allow"` for the three
// restricted states, after the session, tenant and MFA checks (MFA keeps precedence). This file has no database client
// of its own: the gate passes its transaction, so the check runs under row-level security in the caller's tenant.
import { PRE_JOINING_RESTRICTED, type JoiningAccessState, type SessionJoining } from "@hrms/shared";
import type { TenantTransactionClient } from "../tenant-scope.js";
import { AppError } from "../errors.js";
import { addDaysToIso, dateOfIso, isoDateOf, todayInTimeZone } from "../dates.js";

type Reader = Pick<TenantTransactionClient, "employmentEvent" | "employeeJoining" | "tenant">;

export type JoiningAccess = SessionJoining;

const FULL: JoiningAccess = { state: "full", joiningDate: null };

/**
 * The employee's joining date: their latest RECORDED `join` event (decision 46-21). A rescheduled joining appends a
 * correcting `join` event (events are never edited), which may carry an EARLIER date than the one it corrects, so
 * "latest effective date" would keep the obsolete event. Null when they have none (a record that predates spec 35's
 * back-fill).
 */
export const joiningDateOf = async (db: Pick<TenantTransactionClient, "employmentEvent">, employeeId: string): Promise<string | null> => {
  const event = await db.employmentEvent.findFirst({
    where: { employeeId, type: "join" },
    orderBy: [{ createdAt: "desc" }, { effectiveDate: "desc" }],
    select: { effectiveDate: true },
  });
  return event ? isoDateOf(event.effectiveDate) : null;
};

/** Pure rule, for the tests and for callers that already hold the facts. */
export const joiningStateOf = (facts: { joiningDate: string | null; joiningStatus: "pending" | "confirmed" | "cancelled" | null; today: string }): JoiningAccessState => {
  if (facts.joiningStatus === "cancelled") return "cancelled";
  if (facts.joiningDate !== null && facts.joiningDate > facts.today) return "pre_joining";
  if (facts.joiningStatus === "pending") return "awaiting_confirmation";
  return "full";
};

/**
 * Where an employee's joining stands today on the tenant's clock. The common case (no joining row, no join event dated
 * later than yesterday in UTC) answers with two indexed lookups and no clock read.
 */
export const joiningAccessFor = async (db: Reader, tenantId: string, employeeId: string, now: Date = new Date()): Promise<JoiningAccess> => {
  const joining = await db.employeeJoining.findUnique({ where: { employeeId }, select: { status: true } });
  // A superset of "after today" in every time zone (UTC−12 … UTC+14): anything older cannot be in the future anywhere.
  const recentJoin = await db.employmentEvent.findFirst({
    where: { employeeId, type: "join", effectiveDate: { gte: dateOfIso(addDaysToIso(isoDateOf(now), -1)) } },
    select: { id: true },
  });
  if (!joining && !recentJoin) return FULL;

  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant?.timezone ?? "UTC", now);
  const joiningDate = await joiningDateOf(db, employeeId);
  const state = joiningStateOf({ joiningDate, joiningStatus: joining?.status ?? null, today });
  return state === "full" ? FULL : { state, joiningDate };
};

export const isRestricted = (access: JoiningAccess): boolean => access.state !== "full";

// ─── Operational eligibility ─────────────────────────────────────────────────────────────────────
// `Employee.status = active` does NOT mean "has joined": spec 35 projects `active` from the `join` event, so a
// pre-joiner, an unconfirmed joiner and (until the exit lands) a cancelled one are all `active`. Anything that hands
// work to a person — an approval step, an onboarding task, a pool, an HR fallback — must ask this instead, so the work
// never lands on someone the gate keeps on the joining form. Same rule as the gate (`joiningStateOf`); read-only.

/**
 * Of `employeeIds`, the ones who have not operationally joined today on the tenant's clock (pre-joining, awaiting
 * confirmation, or cancelled). The common case — nobody with a joining row or a recent join event — costs two indexed
 * queries and no clock read.
 */
export const notYetJoined = async (db: Reader, tenantId: string, employeeIds: readonly string[], now: Date = new Date()): Promise<Set<string>> => {
  const ids = [...new Set(employeeIds)];
  if (ids.length === 0) return new Set();
  const joinings = await db.employeeJoining.findMany({ where: { employeeId: { in: ids } }, select: { employeeId: true, status: true } });
  const recent = await db.employmentEvent.findMany({
    where: { employeeId: { in: ids }, type: "join", effectiveDate: { gte: dateOfIso(addDaysToIso(isoDateOf(now), -1)) } },
    select: { employeeId: true },
  });
  const candidates = new Set([...joinings.map((row) => row.employeeId), ...recent.map((row) => row.employeeId)]);
  if (candidates.size === 0) return new Set();

  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant?.timezone ?? "UTC", now);
  const statusOf = new Map(joinings.map((row) => [row.employeeId, row.status]));
  const pending = new Set<string>();
  for (const employeeId of candidates) {
    const state = joiningStateOf({ joiningDate: await joiningDateOf(db, employeeId), joiningStatus: statusOf.get(employeeId) ?? null, today });
    if (state !== "full") pending.add(employeeId);
  }
  return pending;
};

/** Whether the employee has joined — may be handed work (approvals, tasks). `Employee.status` alone does not say this. */
export const hasOperationallyJoined = async (db: Reader, tenantId: string, employeeId: string, now: Date = new Date()): Promise<boolean> =>
  !(await notYetJoined(db, tenantId, [employeeId], now)).has(employeeId);

/** The refusal every gated route gives a restricted joiner; the web sends them to the joining form. */
export const preJoiningRestricted = (access: JoiningAccess): AppError =>
  access.state === "cancelled"
    ? new AppError(403, PRE_JOINING_RESTRICTED, "This joining was cancelled. Contact HR.")
    : new AppError(403, PRE_JOINING_RESTRICTED, "Until you join, you can use your joining form only.");
