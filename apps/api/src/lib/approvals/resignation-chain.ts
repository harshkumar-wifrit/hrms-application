import type { ApprovalChainStep } from "@hrms/shared";
import { AppError } from "../errors.js";

export const RESIGNATION_FINAL_STEP_MESSAGE = "The final resignation step must always be HR Admin";

/** Every route to acceptance ends in an unconditional HR Admin decision. Null when the chain obeys it. */
export const resignationChainProblem = (steps: readonly ApprovalChainStep[]): string | null => {
  const final = steps.at(-1);
  if (!final || final.kind !== "role" || final.roleCode !== "hr_admin" || final.condition) return RESIGNATION_FINAL_STEP_MESSAGE;
  return null;
};

/** Refuses a resignation chain that may be published or used without the final HR Admin decision (decision 47-3). */
export const assertResignationChain = (steps: readonly ApprovalChainStep[]): void => {
  const message = resignationChainProblem(steps);
  if (message) throw new AppError(400, "VALIDATION_ERROR", message, "steps");
};
