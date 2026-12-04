// Which protected field groups one onboarding submission writes, from the sections it actually carries. Kept free of
// runtime imports so the rule is unit-tested without a database; the permission pre-check in employee-onboarding-service.ts
// reads exactly this list.
import type { EmployeeOnboardingInput } from "@hrms/shared";

export type ProtectedWriteGroup = "bank" | "medical" | "statutory_id";

export const onboardingWriteGroups = (input: EmployeeOnboardingInput): ProtectedWriteGroup[] => {
  const groups: ProtectedWriteGroup[] = [];
  if (input.disabilityStatus !== null) groups.push("medical");
  if (input.bank) groups.push("bank");
  if (input.statutoryIds.length > 0) groups.push("statutory_id");
  return groups;
};
