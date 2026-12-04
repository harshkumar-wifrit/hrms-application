// Spec 39: what a chain would do for one sample request, worked out WITHOUT writing anything. The preview follows the
// engine's own rules (`planRound` in engine.ts, the same routing functions) so the answer matches a real submission on
// the same day — but it creates no request, no step, no notification and no audit row. Read-only by construction: this
// module imports only read functions from routing.ts and never calls the engine.
import type {
  ApprovalChainPreviewResponse,
  ApprovalChainStep,
  ApprovalPersonRef,
  ApprovalPreviewProblem,
  ApprovalPreviewStep,
} from "@hrms/shared";
import { AppError } from "../errors.js";
import type { TenantTransactionClient } from "../tenant-scope.js";
import { conditionMatches, type ApprovalPayload } from "./conditions.js";
import { buildRoutingContext, holdersOfRoles, loadPerson, resolveHrApprover, resolveStepApprover, type Approver, type RoutingContext } from "./routing.js";

/** A chain longer than this is legal but flagged: nobody can follow it at a glance. Shown as a warning, never blocks. */
export const SANE_CHAIN_STEPS = 5;

export type PreviewSource = "draft" | "active" | "none";

export type PreviewRequester = { userId: string; employeeId: string; name: string };

const refOf = (approver: Approver): ApprovalPersonRef => ({ userId: approver.userId, employeeId: approver.employeeId, name: approver.name });

const whoFor = (step: ApprovalChainStep): string => {
  switch (step.kind) {
    case "role":
      return `the role ${step.roleCode}`;
    case "department_head":
      return "the department head";
    case "user":
      return "the named approver";
    case "reporting_manager":
      return (step.level ?? 1) === 1 ? "the reporting manager" : `the manager ${step.level} levels up`;
  }
};

const problem = (
  code: ApprovalPreviewProblem["code"],
  severity: ApprovalPreviewProblem["severity"],
  stepIndex: number | null,
  message: string,
): ApprovalPreviewProblem => ({ code, severity, stepIndex, message });

/** The requester the preview runs for: an employee in this tenant. A missing employee is a form error, not a 500. */
export const loadPreviewRequester = async (tx: TenantTransactionClient, employeeId: string): Promise<PreviewRequester> => {
  const employee = await tx.employee.findUnique({
    where: { id: employeeId },
    select: { id: true, name: true, user: { select: { id: true } } },
  });
  if (!employee) throw new AppError(400, "VALIDATION_ERROR", "No employee with that id in this organization", "requesterEmployeeId");
  // An employee without a login cannot be a self-approver; the empty id never matches a real user.
  return { userId: employee.user?.id ?? "", employeeId: employee.id, name: employee.name };
};

/**
 * Problems that do not depend on who the requester is: a named person who no longer exists or can no longer log in,
 * and a role with nobody holding it. The engine finds these at submit time; this finds them when a chain is saved.
 */
export const staticProblems = async (tx: TenantTransactionClient, steps: readonly ApprovalChainStep[]): Promise<ApprovalPreviewProblem[]> => {
  const problems: ApprovalPreviewProblem[] = [];
  for (const [index, step] of steps.entries()) {
    if (step.kind === "user") {
      const person = await loadPerson(tx, { userId: step.userId! });
      if (typeof person === "string") {
        problems.push(problem("APPROVER_NOT_FOUND", "blocking", index, `Step ${index + 1} names a person who is not in this organization or can no longer sign in.`));
      }
    }
    if (step.kind === "role") {
      const holders = await holdersOfRoles(tx, { code: step.roleCode! });
      if (holders.length === 0) {
        problems.push(problem("ROLE_HAS_NO_MEMBERS", "warning", index, `Step ${index + 1} needs the role ${step.roleCode}, and nobody holds it yet.`));
      }
    }
  }
  return problems;
};

export type PreviewInput = {
  requestType: string;
  source: PreviewSource;
  steps: readonly ApprovalChainStep[];
  requester: PreviewRequester;
  payload: ApprovalPayload;
  tenantId: string;
};

/** Resolves the chain for one sample request as of today. Pure reads; see the module header. */
export const previewChain = async (tx: TenantTransactionClient, input: PreviewInput): Promise<ApprovalChainPreviewResponse> => {
  const { requester, payload, steps } = input;
  const problems: ApprovalPreviewProblem[] = [];
  const previewSteps: ApprovalPreviewStep[] = [];
  const rc: RoutingContext = await buildRoutingContext(tx, input.tenantId, { userId: requester.userId, employeeId: requester.employeeId });
  const taken = new Set<string>();
  const sampleFields = new Set(Object.keys(payload));

  if (steps.length > SANE_CHAIN_STEPS) {
    problems.push(
      problem("CHAIN_TOO_LONG", "warning", null, `This chain has ${steps.length} steps; more than ${SANE_CHAIN_STEPS} is hard for requesters to follow.`),
    );
  }

  let anyApplies = false;
  for (const [index, step] of steps.entries()) {
    if (step.condition && !sampleFields.has(step.condition.field)) {
      problems.push(
        problem(
          "UNREACHABLE_CONDITION",
          "warning",
          index,
          `Step ${index + 1} depends on ${step.condition.field}, which the sample request does not carry, so the condition was judged against nothing.`,
        ),
      );
    }
    const matched = step.condition ? conditionMatches(step.condition, payload) : null;
    if (matched === false) {
      previewSteps.push({
        stepIndex: index,
        kind: step.kind,
        approver: null,
        condition: step.condition ?? null,
        conditionMatched: false,
        skipped: true,
        slaHours: step.slaHours ?? null,
      });
      continue;
    }
    anyApplies = true;

    // A step that would route back to the requester is flagged; the engine skips them and falls to the next person.
    if (step.kind === "user" && step.userId === requester.userId && requester.userId !== "") {
      problems.push(problem("SELF_APPROVAL", "warning", index, `Step ${index + 1} names the requester, so it would approve their own request. The engine skips it.`));
    }
    if (step.kind === "role") {
      const holders = await holdersOfRoles(tx, { code: step.roleCode! });
      // A role nobody holds is a configuration error, so it blocks publishing even though a live request would escalate
      // to HR. The escalation is the runtime safety net, not a reason to save a chain that names an empty role.
      if (holders.length === 0) {
        problems.push(
          problem("NO_ELIGIBLE_APPROVER", "blocking", index, `Step ${index + 1} needs the role ${step.roleCode}, and nobody holds it. Give the role a holder or change the step.`),
        );
      } else if (holders.every((userId) => userId === requester.userId)) {
        problems.push(problem("SELF_APPROVAL", "warning", index, `Step ${index + 1}: the requester is the only holder of ${step.roleCode}.`));
      }
    }

    const resolution = await resolveStepApprover(rc, step, taken);
    let approver: Approver | null = resolution.approver;
    if (!approver) {
      // Same as the engine: nobody in the chain can take it, so it goes to HR; if HR cannot either, the submit would fail.
      const hr = await resolveHrApprover(rc, taken);
      approver = hr.approver;
      // Feature 47 (resignation only, so other types' previews are unchanged): say plainly that the configured approver
      // is missing — e.g. the department has no head — instead of silently showing an HR name for that step.
      if (approver && input.requestType === "resignation") {
        const why = resolution.passedOver.length
          ? resolution.passedOver.join("; ")
          : step.kind === "department_head"
            ? "the requester's department has no department head (set one under Core HR → Departments)"
            : "nobody could be found";
        problems.push(
          problem("STEP_FALLS_BACK_TO_HR", "warning", index, `Step ${index + 1} (${whoFor(step)}): ${why}. The step would go to HR (${approver.name}) instead.`),
        );
      }
      if (!approver) {
        problems.push(
          problem(
            "NO_ELIGIBLE_APPROVER",
            "blocking",
            index,
            `No one can take step ${index + 1} (${whoFor(step)})${resolution.passedOver.length ? `: ${resolution.passedOver.join("; ")}` : ""}, and no HR administrator can take it either.`,
          ),
        );
      }
    }
    if (approver) taken.add(approver.userId);

    previewSteps.push({
      stepIndex: index,
      kind: step.kind,
      approver: approver ? refOf(approver) : null,
      condition: step.condition ?? null,
      conditionMatched: matched,
      skipped: false,
      slaHours: step.slaHours ?? null,
    });
  }

  if (!anyApplies) {
    // The engine sends a request with no applying step straight to HR: say so, and check HR can take it.
    const hr = await resolveHrApprover(rc, taken);
    problems.push(
      hr.approver
        ? problem("NO_STEP_APPLIES", "warning", null, "No step applies to this sample request, so it would go straight to HR.")
        : problem("NO_ELIGIBLE_APPROVER", "blocking", null, "No step applies to this sample request, and no HR administrator can take it."),
    );
  }

  return {
    requestType: input.requestType,
    source: input.source,
    requester: { userId: requester.userId, employeeId: requester.employeeId, name: requester.name },
    steps: previewSteps,
    problems,
    canPublish: !problems.some((entry) => entry.severity === "blocking"),
    previewedAt: new Date().toISOString(),
  };
};
