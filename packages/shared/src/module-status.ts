import { SubStatus } from "./enums.ts";
import type { EffectiveModuleStatus } from "./enums.ts";

export const EXPIRING_WINDOW_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

type ModuleStatusInput = { status: SubStatus; endsAt: Date; graceDays: number };

const graceEndsAt = ({ endsAt, graceDays }: Pick<ModuleStatusInput, "endsAt" | "graceDays">): Date =>
  new Date(endsAt.getTime() + graceDays * MS_PER_DAY);

/**
 * The single place module-status rules live. The stored `status` column is not trusted on its own —
 * nothing updates it when `endsAt` passes — so gating, the session, the tenants list and the detail
 * page all derive the effective status from it here. Order matters: a manual suspension always wins.
 */
export const deriveModuleStatus = (module: ModuleStatusInput, now: Date): EffectiveModuleStatus => {
  if (module.status === SubStatus.Suspended) return "suspended";
  if (now > graceEndsAt(module)) return "expired";
  if (now > module.endsAt) return "grace";
  if (module.endsAt.getTime() - now.getTime() <= EXPIRING_WINDOW_DAYS * MS_PER_DAY) return "expiring";
  return "active";
};

/** Whole days of grace remaining (rounded up), or 0 when the module is not in grace. */
export const graceDaysLeft = (module: ModuleStatusInput, now: Date): number =>
  deriveModuleStatus(module, now) === "grace"
    ? Math.ceil((graceEndsAt(module).getTime() - now.getTime()) / MS_PER_DAY)
    : 0;

// Expired and suspended lock a module (MODULE_LOCKED); active, expiring and grace keep it usable.
export const isModuleUsable = (status: EffectiveModuleStatus): boolean =>
  status === "active" || status === "expiring" || status === "grace";
