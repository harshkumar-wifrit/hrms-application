// Tenant reconciliation: brings ONE named company's system-owned infrastructure up to the shared definitions.
//
// It is deliberately narrow (see system-defaults.ts for the rule): it adds what is missing and reports the rest. It never
// overwrites a configuration, restores a grant an administrator removed, publishes a policy, changes ownership, deletes a
// row, or touches another company. There is no "all tenants" entry point; the CLI requires a tenant selector and defaults
// to a dry run. A second apply of the same tenant writes nothing (the planner only emits what is missing).
import { Role } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { platformPrisma } from "../../lib/prisma.js";
import { planSystemDefaults, applySystemAdditions, type SystemAddition, type SystemPlan } from "./system-defaults.js";

export type ReconcileReport = {
  tenant: { id: string; name: string; slug: string };
  mode: "dry-run" | "apply";
  /** What is (or, in a dry run, would be) added, by area. */
  additions: { area: string; key: string }[];
  /** Rows written per area when applied; empty in a dry run or when nothing was missing. */
  written: Record<string, number>;
  preserved: SystemPlan["preserved"];
  /** Items that need an administrator's decision. Never changed automatically. */
  reviews: SystemPlan["reviews"];
};

const AREA: Record<SystemAddition["kind"], string> = {
  job_schedule: "job_schedule",
  document_type: "document_type",
  role_template: "role",
  policy_draft: "policy_draft",
  resignation_chain: "approval_chain",
  regularization_chain: "approval_chain",
};

const summarise = (additions: SystemAddition[]): ReconcileReport["additions"] =>
  additions.map((addition) => ({ area: AREA[addition.kind], key: addition.key }));

/**
 * Plans (dry run) or applies reconciliation for one tenant, identified by id or slug. `operatorEmail` is required to
 * apply: the platform administrator who runs it is recorded as the audit actor, never a company user.
 */
export const reconcileTenant = async (
  selector: string,
  options: { apply: boolean; operatorEmail?: string },
): Promise<ReconcileReport> => {
  const tenant = await platformPrisma.tenant.findFirst({
    where: { OR: [{ id: selector }, { slug: selector }] },
    select: { id: true, name: true, slug: true },
  });
  if (!tenant) throw new AppError(404, "NOT_FOUND", `No company matches "${selector}"`);

  if (!options.apply) {
    const plan = await planSystemDefaults(platformPrisma, tenant.id);
    return { tenant, mode: "dry-run", additions: summarise(plan.additions), written: {}, preserved: plan.preserved, reviews: plan.reviews };
  }

  const operator = options.operatorEmail
    ? await platformPrisma.user.findFirst({ where: { tenantId: null, role: Role.PlatformAdmin, email: { equals: options.operatorEmail, mode: "insensitive" } }, select: { id: true } })
    : null;
  if (!operator) throw new AppError(400, "VALIDATION_ERROR", "Applying reconciliation needs --operator=<platform admin email>; it is recorded as the actor.");

  return platformPrisma.$transaction(async (tx) => {
    // Serialises concurrent reconciliations of one company: the second waits, then plans against the first one's rows.
    await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenant.id} FOR UPDATE`;
    const plan = await planSystemDefaults(tx, tenant.id);
    if (plan.additions.length === 0) {
      return { tenant, mode: "apply" as const, additions: [], written: {}, preserved: plan.preserved, reviews: plan.reviews };
    }

    const written = await applySystemAdditions(tx, tenant.id, plan.additions, {
      draftAuthorUserId: operator.id,
      actorUserId: operator.id,
      catchUp: true,
    });
    await writeAudit(tx, {
      tenantId: tenant.id,
      actorUserId: operator.id,
      action: "tenant.reconcile",
      recordType: "Tenant",
      recordId: tenant.id,
      diff: { added: { from: null, to: written }, reviewItems: { from: null, to: plan.reviews.length } },
      reason: "System reconciliation to the shared standard. Existing configuration was not changed.",
    });
    return { tenant, mode: "apply" as const, additions: summarise(plan.additions), written, preserved: plan.preserved, reviews: plan.reviews };
  });
};

/** Human-readable report for the CLI. Plain text, no connection details. */
export const formatReconcileReport = (report: ReconcileReport): string => {
  const lines: string[] = [];
  lines.push(`Tenant: ${report.tenant.name} (slug ${report.tenant.slug}, id ${report.tenant.id})`);
  lines.push(`Mode: ${report.mode === "dry-run" ? "DRY RUN, nothing written" : "APPLIED"}`);
  lines.push("");
  lines.push(`Missing system infrastructure — ${report.mode === "dry-run" ? "would be added" : "added"} (${report.additions.length}):`);
  if (report.additions.length === 0) lines.push("  none");
  for (const item of report.additions) lines.push(`  + ${item.area}: ${item.key}`);
  if (report.mode === "apply" && Object.keys(report.written).length > 0) lines.push(`  written: ${JSON.stringify(report.written)}`);
  lines.push("");
  lines.push(`Preserved (already present or customised) (${report.preserved.length}):`);
  for (const item of report.preserved) lines.push(`  = ${item.area}: ${item.key} — ${item.message}`);
  lines.push("");
  lines.push(`Needs administrator review — NOT changed (${report.reviews.length}):`);
  if (report.reviews.length === 0) lines.push("  none");
  for (const item of report.reviews) lines.push(`  ? ${item.area}: ${item.key} — ${item.message}`);
  return lines.join("\n");
};
