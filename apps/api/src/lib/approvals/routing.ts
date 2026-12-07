// Who approves a step (spec 37, APR-001/APR-002): resolving a chain step to one person from the LIVE hierarchy as of
// today, and deciding whether a person may approve a given request at all.
//
// Eligible means all of:
//   - an active login whose employee (if any) has not left, and has joined (not a pre-joiner or an unconfirmed
//     joiner — `hasOperationallyJoined`, spec 46);
//   - not the requester, and not anyone in the requester's subordinate line (their reports, direct or indirect —
//     APR-002: nobody approves a request from their own boss);
//   - not already approving an earlier step of the same round (one person never holds two steps);
//   - `approval:act` reaching the requester (a manager approves for their team, a department head for their
//     department — "approvers act only on requests inside their data scope");
//   - no segregation-of-duties conflict in the union of everything their roles give them (spec 26).
// The first eligible candidate wins; everyone passed over is named in the step's note. A step nobody can take goes to
// HR — never skipped silently.
import { dateOfIso, todayInTimeZone } from "../dates.js";
import { loadAccess } from "../access/access.js";
import type { Access } from "../access/rbac.js";
import { canReachEmployee, resolveTeamEmployeeIds } from "../access/scope.js";
import { findSodConflict } from "../access/sod.js";
import { hasOperationallyJoined } from "../onboarding/joining-access.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { TenantTransactionClient } from "../tenant-scope.js";
import type { ApprovalChainStep } from "@hrms/shared";

type Db = TenantTransactionClient;

export type Requester = { userId: string; employeeId: string };

export type Approver = { userId: string; employeeId: string | null; name: string };

/** What routing needs for one request; `subordinates` is read once per request, from today's reporting lines. */
export type RoutingContext = {
  tx: Db;
  tenantId: string;
  requester: Requester;
  day: Date;
  subordinates: ReadonlySet<string>;
};

export type StepResolution = { approver: Approver | null; passedOver: string[] };

// A reporting chain longer than this is malformed; walking stops rather than looping.
const MAX_HOPS = 25;

/** Today on the tenant's wall clock, as the day reporting lines must cover. */
export const tenantDay = async (tx: Pick<Db, "tenant">, tenantId: string): Promise<{ iso: string; day: Date }> => {
  const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  const iso = todayInTimeZone(tenant?.timezone ?? "UTC");
  return { iso, day: dateOfIso(iso) };
};

export const buildRoutingContext = async (tx: Db, tenantId: string, requester: Requester): Promise<RoutingContext> => {
  const { day } = await tenantDay(tx, tenantId);
  const subordinates = new Set(await resolveTeamEmployeeIds(requester.employeeId, tx));
  return { tx, tenantId, requester, day, subordinates };
};

const primaryLineOn = (day: Date): Prisma.ReportingLineWhereInput => ({
  kind: "primary",
  effectiveFrom: { lte: day },
  OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
});

/** The employee's primary manager on `day` (spec 35), or null. Dotted lines never route approvals. */
export const managerOn = async (tx: Pick<Db, "reportingLine">, employeeId: string, day: Date): Promise<string | null> =>
  (await tx.reportingLine.findFirst({ where: { employeeId, ...primaryLineOn(day) }, select: { managerEmployeeId: true } }))?.managerEmployeeId ??
  null;

/** `employeeId`'s managers on `day`, nearest first. */
export const managersAbove = async function* (tx: Db, employeeId: string, day: Date): AsyncGenerator<string> {
  const seen = new Set([employeeId]);
  let current = await managerOn(tx, employeeId, day);
  for (let hop = 0; current && !seen.has(current) && hop < MAX_HOPS; hop += 1) {
    yield current;
    seen.add(current);
    current = await managerOn(tx, current, day);
  }
};

export type Candidate = { userId: string } | { employeeId: string };

/** The people a chain step could route to, in the order they are tried. */
const candidatesFor = async function* (rc: RoutingContext, step: ApprovalChainStep): AsyncGenerator<Candidate> {
  const { tx, requester, day } = rc;
  switch (step.kind) {
    case "reporting_manager": {
      // Level n is the n-th manager up; when that person cannot approve, the one above them is next.
      let level = 0;
      for await (const managerId of managersAbove(tx, requester.employeeId, day)) {
        level += 1;
        if (level >= (step.level ?? 1)) yield { employeeId: managerId };
      }
      return;
    }
    case "department_head": {
      const employee = await tx.employee.findUnique({
        where: { id: requester.employeeId },
        select: { department: { select: { headEmployeeId: true } } },
      });
      const headId = employee?.department?.headEmployeeId;
      if (!headId) return;
      yield { employeeId: headId };
      for await (const managerId of managersAbove(tx, headId, day)) yield { employeeId: managerId };
      return;
    }
    case "role": {
      for (const userId of await holdersOfRoles(tx, { code: step.roleCode! })) yield { userId };
      return;
    }
    case "user": {
      yield { userId: step.userId! };
      return;
    }
  }
};

/** Users holding an active role matching `where`, oldest assignment first (a stable, explainable order). */
export const holdersOfRoles = async (tx: Db, where: Prisma.RoleDefinitionWhereInput): Promise<string[]> => {
  const rows = await tx.userRole.findMany({
    where: { role: { status: "active", ...where } },
    orderBy: [{ grantedAt: "asc" }, { id: "asc" }],
    select: { userId: true },
  });
  return [...new Set(rows.map((row) => row.userId))];
};

/**
 * Who HR is when a step needs it: holders of HR Admin (or a role cloned from it). The PRD (section 6.2, APR-004) says
 * a step with no eligible approver "escalates to HR" — and nothing else. Decision DEC-3 (23 Nov) removed the earlier
 * Super Admin fallback: when no HR Admin can take a step, the caller fails the request safely; nothing is approved and
 * no permission is granted to anyone who does not hold one.
 */
export const hrCandidateUserIds = async (tx: Db): Promise<string[]> => {
  return holdersOfRoles(tx, { OR: [{ code: "hr_admin" }, { basedOn: "hr_admin" }] });
};

export type Person = { userId: string; employeeId: string | null; name: string; userStatus: string; employeeStatus: string | null };

export const loadPerson = async (tx: Db, candidate: Candidate): Promise<Person | string> => {
  if ("employeeId" in candidate) {
    const employee = await tx.employee.findUnique({
      where: { id: candidate.employeeId },
      select: { id: true, name: true, status: true, user: { select: { id: true, status: true } } },
    });
    if (!employee) return "is not on record";
    if (!employee.user) return `${employee.name} has no login`;
    return { userId: employee.user.id, employeeId: employee.id, name: employee.name, userStatus: employee.user.status, employeeStatus: employee.status };
  }
  const user = await tx.user.findUnique({
    where: { id: candidate.userId },
    select: { id: true, name: true, email: true, status: true, employee: { select: { id: true, name: true, status: true } } },
  });
  if (!user) return "is not a user of this company";
  return {
    userId: user.id,
    employeeId: user.employee?.id ?? null,
    name: user.employee?.name ?? user.name ?? user.email,
    userStatus: user.status,
    employeeStatus: user.employee?.status ?? null,
  };
};

/** Where a delegation of approvals is in force on `day` (a calendar day in the tenant's zone, both ends inclusive). */
export const activeDelegationOn = (day: Date): Prisma.DelegationWhereInput => ({
  kind: "approvals",
  status: "active",
  fromDate: { lte: day },
  toDate: { gte: day },
});

/** Every permission the access holds, for the segregation-of-duties check. */
const permissionsOfAccess = (access: Access): Set<string> => new Set(access.grants.keys());

/**
 * Why `candidate` may not approve this request, or null when they may. `taken` holds the users already approving an
 * earlier step of the round (or who already acted on one).
 *
 * `via` is the access of the approver a DELEGATE covers for (spec 38): the delegate borrows that person's reach over
 * the requester ("only inside the delegator's scope"), while the person's own duties still decide whether they may
 * approve at all (segregation of duties) — so the reach check reads `via`, and the SoD check reads their own access.
 */
export const ineligibility = async (
  rc: RoutingContext,
  person: Person,
  taken: ReadonlySet<string>,
  via?: Access,
): Promise<string | null> => {
  const { tx, requester } = rc;
  if (person.userId === requester.userId || person.employeeId === requester.employeeId) return `${person.name} is the requester`;
  if (person.userStatus !== "active") return `${person.name} has no active login`;
  if (person.employeeStatus === "exited") return `${person.name} has left`;
  // `active` does not mean joined: a pre-joiner or unconfirmed joiner can open only their joining form (spec 46).
  if (person.employeeId && !(await hasOperationallyJoined(tx, rc.tenantId, person.employeeId))) return `${person.name} has not joined yet`;
  if (person.employeeId && rc.subordinates.has(person.employeeId)) return `${person.name} reports to the requester`;
  if (taken.has(person.userId)) return `${person.name} already approves an earlier step`;

  const access = await loadAccess(tx, { id: person.userId, employeeId: person.employeeId });
  if (!(await canReachEmployee(tx, via ?? access, "approval:act", requester.employeeId))) {
    return via ? `${person.name} cannot cover for an approver who has no say over this employee` : `${person.name} cannot approve requests for this employee`;
  }
  const conflict = findSodConflict(permissionsOfAccess(access));
  if (conflict) return `${person.name} holds conflicting duties (${conflict.permissions.join(" + ")})`;
  return null;
};

const firstEligible = async (rc: RoutingContext, candidates: AsyncIterable<Candidate>, taken: ReadonlySet<string>): Promise<StepResolution> => {
  const passedOver: string[] = [];
  const tried = new Set<string>();
  for await (const candidate of candidates) {
    const person = await loadPerson(rc.tx, candidate);
    if (typeof person === "string") {
      passedOver.push(person);
      continue;
    }
    if (tried.has(person.userId)) continue;
    tried.add(person.userId);
    const reason = await ineligibility(rc, person, taken);
    if (!reason) return { approver: { userId: person.userId, employeeId: person.employeeId, name: person.name }, passedOver };
    passedOver.push(reason);
  }
  return { approver: null, passedOver };
};

/** The approver of one chain step, as of today. */
export const resolveStepApprover = (rc: RoutingContext, step: ApprovalChainStep, taken: ReadonlySet<string>): Promise<StepResolution> =>
  firstEligible(rc, candidatesFor(rc, step), taken);

/** The approver who takes over from someone who can no longer approve: their own managers, nearest first (PRD §6.2). */
export const resolveReplacementAbove = async (rc: RoutingContext, employeeId: string | null, taken: ReadonlySet<string>): Promise<StepResolution> => {
  if (!employeeId) return { approver: null, passedOver: [] };
  const above = async function* (): AsyncGenerator<Candidate> {
    for await (const managerId of managersAbove(rc.tx, employeeId, rc.day)) yield { employeeId: managerId };
  };
  return firstEligible(rc, above(), taken);
};

/** The HR person a step goes to when nobody in the chain can take it. */
export const resolveHrApprover = async (rc: RoutingContext, taken: ReadonlySet<string>): Promise<StepResolution> => {
  const ids = await hrCandidateUserIds(rc.tx);
  const candidates = async function* (): AsyncGenerator<Candidate> {
    for (const userId of ids) yield { userId };
  };
  return firstEligible(rc, candidates(), taken);
};

/** Whether the person behind an existing step may still approve it (they may have left or lost their role since). */
export const stillEligible = async (rc: RoutingContext, userId: string, taken: ReadonlySet<string>): Promise<string | null> => {
  const person = await loadPerson(rc.tx, { userId });
  if (typeof person === "string") return person;
  return ineligibility(rc, person, taken);
};

// ─── Delegates (spec 38) ────────────────────────────────────────────────────────────────────────

/** Whoever `employeeId` reports to, directly or indirectly, on `day` — the people whose requests they may never approve. */
export const superiorsOf = async (tx: Db, employeeId: string, day: Date): Promise<Set<string>> => {
  const superiors = new Set<string>();
  for await (const managerId of managersAbove(tx, employeeId, day)) superiors.add(managerId);
  return superiors;
};

/**
 * Why `delegateUserId` may not decide this request for `delegatorUserId`, or null when they may. A delegate is held to
 * the rules of any approver — not the requester, not in the requester's subordinate line, not already on an earlier
 * step, an active login, no segregation-of-duties conflict of their own (APR-002, PRD §7 rule 4) — but borrows the
 * DELEGATOR's reach over the requester, and is refused while they are themselves away on a delegation of their own
 * ("a delegate who is themselves out is not eligible"; delegation does not chain, so a request is never passed on twice).
 */
export const delegateIneligibility = async (
  rc: RoutingContext,
  delegateUserId: string,
  delegatorUserId: string,
  taken: ReadonlySet<string>,
): Promise<string | null> => {
  const { tx } = rc;
  const person = await loadPerson(tx, { userId: delegateUserId });
  if (typeof person === "string") return person;
  const delegator = await tx.user.findUnique({ where: { id: delegatorUserId }, select: { id: true, employeeId: true } });
  if (!delegator) return "The approver they cover for is not a user of this company";

  const away = await tx.delegation.findFirst({ where: { delegatorUserId: delegateUserId, ...activeDelegationOn(rc.day) }, select: { id: true } });
  if (away) return `${person.name} is away and has delegated their own approvals`;

  // Spec 78 §8.6: someone whose own approval authority was individually denied cannot decide approvals as a delegate either.
  const denied = await tx.userPermissionOverride.findFirst({
    where: { userId: delegateUserId, permission: "approval:act", effect: "deny", revokedAt: null },
    select: { id: true },
  });
  if (denied) return `${person.name} may not approve requests (their approval permission is denied)`;

  return ineligibility(rc, person, taken, await loadAccess(tx, delegator));
};
