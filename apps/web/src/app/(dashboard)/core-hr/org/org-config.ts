import type { OrgKind } from "@hrms/shared";

export const KIND_PATHS: Record<OrgKind, string> = {
  department: "/api/core-hr/departments",
  designation: "/api/core-hr/designations",
};

export function capitalize(value: string): string {
  return `${value[0]!.toUpperCase()}${value.slice(1)}`;
}
