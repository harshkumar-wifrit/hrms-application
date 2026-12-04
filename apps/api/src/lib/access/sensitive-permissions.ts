// Which permissions the periodic access review (PRD §7 rule 7, spec 26) looks at: the ones that let a person
// see or move the most. Decided by the key's shape rather than listed, so a permission a later spec adds in
// one of these families is reviewed from the day it exists instead of waiting for someone to remember it:
//
//   field:*        protected personal data (spec 27)
//   role:*         changing who may do what
//   audit:*        reading or exporting the trail of everything
//   *:export       taking data out of the system
//   payroll:*      paying people
//   bank_change:*  where the money goes
const SENSITIVE_PREFIXES = ["field:", "role:", "audit:", "payroll:", "bank_change:"] as const;
const SENSITIVE_SUFFIXES = [":export"] as const;

export const isSensitivePermission = (permission: string): boolean =>
  SENSITIVE_PREFIXES.some((prefix) => permission.startsWith(prefix)) ||
  SENSITIVE_SUFFIXES.some((suffix) => permission.endsWith(suffix));
