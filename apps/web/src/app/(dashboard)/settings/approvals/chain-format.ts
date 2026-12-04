// Spec 39: the approval chain screen's pure helpers — how a step reads, how a problem is grouped, and whether publish is
// allowed. No React, no I/O, so the rules the screen shows are the rules the unit tests check.
import type { ApprovalChainPreviewResponse, ApprovalChainStep, ApprovalPreviewProblem, ApprovalStepKind } from "@hrms/shared";

export const STEP_KIND_LABEL: Record<ApprovalStepKind, string> = {
  reporting_manager: "Reporting manager",
  department_head: "Department head",
  role: "A role",
  user: "A named person",
};

const OPERATOR_SYMBOL: Record<string, string> = { eq: "=", neq: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤" };

/** One line describing a step, e.g. "Reporting manager, level 2", "Role finance_executive, if amount > 50000". */
export const describeStep = (step: ApprovalChainStep): string => {
  const who =
    step.kind === "reporting_manager"
      ? (step.level ?? 1) === 1
        ? "Reporting manager"
        : `Manager ${step.level} levels up`
      : step.kind === "department_head"
        ? "Department head"
        : step.kind === "role"
          ? `Role ${step.roleCode ?? "(not chosen)"}`
          : "A named person";
  const when = step.condition ? `, if ${step.condition.field} ${OPERATOR_SYMBOL[step.condition.op] ?? step.condition.op} ${String(step.condition.value)}` : "";
  const sla = step.slaHours ? ` (SLA ${step.slaHours} h)` : "";
  return `${who}${when}${sla}`;
};

/** Blocking problems first, then warnings, each keeping the order the server gave them. */
export const groupProblems = (problems: readonly ApprovalPreviewProblem[]) => ({
  blocking: problems.filter((entry) => entry.severity === "blocking"),
  warnings: problems.filter((entry) => entry.severity === "warning"),
});

/**
 * Publish is allowed only on a preview that (a) ran on the draft being published, (b) has no blocking problem, and
 * (c) was run after the last edit. The server enforces (b) again; this stops the button before a round trip.
 */
export const canPublishNow = (preview: ApprovalChainPreviewResponse | null, draftEditedAfterPreview: boolean): boolean =>
  preview !== null && preview.source === "draft" && preview.canPublish && !draftEditedAfterPreview;

/** The message under a blocked publish: the first blocking problem, or nothing. */
export const publishBlockedReason = (preview: ApprovalChainPreviewResponse | null, edited: boolean): string | null => {
  if (!preview) return "Preview the chain for a sample request before publishing.";
  if (edited) return "The draft changed since the last preview. Preview it again before publishing.";
  if (preview.source !== "draft") return "Save a draft to publish. The preview ran on the chain in force.";
  const first = preview.problems.find((entry) => entry.severity === "blocking");
  return first ? first.message : null;
};

// ─── The simple workflow builder (Settings → Policies → Approval chains) ──────────────────────────────────────────────
// Friendly names over the engine's own step kinds. Nothing here is a new approver type: each option is a step the
// existing resolver (apps/api/src/lib/approvals/routing.ts) already routes, and the stored step keeps its internal codes.

/** Display names for the request types the Policies page shows as cards. Anything else falls back to the server's label. */
export const REQUEST_TYPE_TITLE: Record<string, string> = {
  profile_change: "Profile Change Approval",
  resignation: "Resignation Approval",
};

export const requestTypeTitle = (requestType: string, serverLabel?: string): string => {
  const known = REQUEST_TYPE_TITLE[requestType];
  if (known) return known;
  const label = serverLabel ?? requestType.replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export type ApproverOption = { id: string; label: string; hint: string; step: ApprovalChainStep };

/**
 * The approvers the simple editor offers. Role options are the role templates that carry `approval:act` (a role
 * without it can never pass the engine's eligibility check). Organization Admin is not offered: it has no approval:act.
 */
export const APPROVER_OPTIONS: readonly ApproverOption[] = [
  { id: "manager", label: "Reporting Manager", hint: "The requester's own manager. If they can't approve, the manager above them takes it.", step: { kind: "reporting_manager", level: 1 } },
  { id: "manager_2", label: "Manager's Manager", hint: "Two levels up the requester's reporting line.", step: { kind: "reporting_manager", level: 2 } },
  { id: "department_head", label: "Department Head", hint: "The head set on the requester's department (Core HR → Departments).", step: { kind: "department_head" } },
  { id: "role:hr_admin", label: "HR Administrator", hint: "Anyone holding the HR Admin role, other than the requester.", step: { kind: "role", roleCode: "hr_admin" } },
  { id: "role:finance_executive", label: "Finance Executive", hint: "Anyone holding the Finance Executive role.", step: { kind: "role", roleCode: "finance_executive" } },
  { id: "role:super_admin", label: "Super Admin", hint: "Anyone holding the Super Admin role.", step: { kind: "role", roleCode: "super_admin" } },
];

export const CUSTOM_APPROVER = "custom";

/** Which simple option a stored step is, or `custom` when the simple editor cannot show it (it stays as it is). */
export const approverOptionId = (step: ApprovalChainStep): string => {
  if (step.kind === "reporting_manager") {
    const level = step.level ?? 1;
    return level === 1 ? "manager" : level === 2 ? "manager_2" : CUSTOM_APPROVER;
  }
  if (step.kind === "department_head") return "department_head";
  if (step.kind === "role") return APPROVER_OPTIONS.some((option) => option.id === `role:${step.roleCode}`) ? `role:${step.roleCode}` : CUSTOM_APPROVER;
  return CUSTOM_APPROVER;
};

/** Replaces who approves a step; the step's time limit and condition are kept. */
export const applyApproverOption = (step: ApprovalChainStep, optionId: string): ApprovalChainStep => {
  const option = APPROVER_OPTIONS.find((candidate) => candidate.id === optionId);
  if (!option) return step;
  const next: ApprovalChainStep = { ...option.step };
  if (step.slaHours !== undefined) next.slaHours = step.slaHours;
  if (step.condition !== undefined) next.condition = step.condition;
  return next;
};

/** Who approves a step, in words: "HR Administrator", "Manager 3 levels up", "Role: regional_hr". */
export const approverLabel = (step: ApprovalChainStep): string => {
  const id = approverOptionId(step);
  const option = APPROVER_OPTIONS.find((candidate) => candidate.id === id);
  if (option) return option.label;
  if (step.kind === "reporting_manager") return `Manager ${step.level ?? 1} levels up`;
  if (step.kind === "role") return `Role: ${step.roleCode ?? "not chosen"}`;
  if (step.kind === "user") return "A named person";
  return STEP_KIND_LABEL[step.kind];
};

/** "24 hours", "2 days", or null when the step has no time limit. */
export const formatSla = (hours: number | undefined): string | null => {
  if (!hours) return null;
  if (hours % 24 === 0) return hours === 24 ? "1 day" : `${hours / 24} days`;
  return hours === 1 ? "1 hour" : `${hours} hours`;
};

/** A condition in words, e.g. "only when amount > 50000". */
export const describeCondition = (step: ApprovalChainStep): string | null =>
  step.condition ? `only when ${step.condition.field} ${OPERATOR_SYMBOL[step.condition.op] ?? step.condition.op} ${String(step.condition.value)}` : null;

/** Mirrors the server's resignation rule (decision 47-3): the last step is an unconditional HR Admin step. */
export const resignationRuleProblem = (requestType: string, steps: readonly ApprovalChainStep[]): string | null => {
  if (requestType !== "resignation") return null;
  const final = steps.at(-1);
  if (final && final.kind === "role" && final.roleCode === "hr_admin" && !final.condition) return null;
  return "A resignation must end with HR Administrator as the final, unconditional step: HR's decision is the acceptance. You can save this as a draft, but it can't be published until HR Administrator is the last step.";
};

/** The sequence in plain words, for the read view and the preview: submit, each step, done. */
export const describeSequence = (steps: readonly ApprovalChainStep[]): string[] => [
  "Employee submits the request.",
  ...steps.map((step, index) => {
    const sla = formatSla(step.slaHours);
    const condition = describeCondition(step);
    return `${index + 1}. ${approverLabel(step)} reviews${condition ? ` (${condition})` : ""}${sla ? `, within ${sla}` : ""}.`;
  }),
  `${steps.length + 1}. Request is completed.`,
];

/** The step Add Step creates: the reporting manager first, then HR Administrator, then the reporting manager again. */
export const defaultNewStep = (steps: readonly ApprovalChainStep[]): ApprovalChainStep => {
  if (steps.length === 0) return { kind: "reporting_manager", level: 1 };
  if (!steps.some((step) => step.kind === "role" && step.roleCode === "hr_admin")) return { kind: "role", roleCode: "hr_admin" };
  return { kind: "reporting_manager", level: 1 };
};

/** Moves a step up (-1) or down (+1); step numbers follow the array order, so they renumber themselves. */
export const moveStep = <T>(steps: readonly T[], index: number, delta: number): T[] => {
  const target = index + delta;
  if (target < 0 || target >= steps.length) return [...steps];
  const next = [...steps];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
};
