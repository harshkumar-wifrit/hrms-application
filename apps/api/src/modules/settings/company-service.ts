import { OrgUnitStatus, type CompanySettings, type UpdateCompanyInput } from "@hrms/shared";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

type CompanyContext = { tenantId: string; actorUserId: string };

type CompanyRow = {
  name: string;
  slug: string;
  timezone: string;
  address: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
};

const EDITABLE_FIELDS = ["name", "timezone", "address", "contactEmail", "contactPhone"] as const;

const toCompany = (row: CompanyRow, legalEntityCount: number): CompanySettings => ({
  name: row.name,
  slug: row.slug,
  timezone: row.timezone,
  address: row.address,
  contactEmail: row.contactEmail,
  contactPhone: row.contactPhone,
  legalEntityCount,
});

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Company not found");

/** Changed fields only, as `{ from, to }` pairs — nothing when the form was saved untouched. */
export const diffCompany = (current: CompanyRow, next: UpdateCompanyInput): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of EDITABLE_FIELDS) {
    if (current[field] !== next[field]) diff[field] = { from: current[field], to: next[field] };
  }
  return diff;
};

// Tenant is not rewritten by the tenant-scope extension (its own id *is* the tenant), so the filter below is explicit —
// with the tenantId withTenant took from the verified token, never anything from the request. Row-level security
// (policy on Tenant.id) is the backstop: hrms_app can read and update only its own tenant row.
export const getCompany = async (tenantId: string): Promise<CompanySettings> => {
  const [tenant, legalEntityCount] = await Promise.all([
    tenantPrisma.tenant.findUnique({ where: { id: tenantId } }),
    tenantPrisma.legalEntity.count({ where: { status: OrgUnitStatus.Active } }),
  ]);
  if (!tenant) throw notFound();
  return toCompany(tenant, legalEntityCount);
};

export const updateCompany = async (input: UpdateCompanyInput, ctx: CompanyContext): Promise<CompanySettings> =>
  tenantTransaction(async (tx) => {
    const current = await tx.tenant.findUnique({ where: { id: ctx.tenantId } });
    if (!current) throw notFound();

    // Read-only on this screen: entities are managed under Core HR → Organization.
    const legalEntityCount = await tx.legalEntity.count({ where: { status: OrgUnitStatus.Active } });

    const diff = diffCompany(current, input);
    // Nothing changed: no write, no audit row.
    if (Object.keys(diff).length === 0) return toCompany(current, legalEntityCount);

    const updated = await tx.tenant.update({
      where: { id: ctx.tenantId },
      data: {
        name: input.name,
        timezone: input.timezone,
        address: input.address,
        contactEmail: input.contactEmail,
        contactPhone: input.contactPhone,
      },
    });

    // Section 15: schedules that inherited the company's timezone move with it, in this transaction. A schedule that was
    // given its own zone (its timezone differs from the company's previous one) is left exactly as configured.
    if (updated.timezone !== current.timezone) {
      const moved = await tx.jobSchedule.updateMany({
        where: { tenantId: ctx.tenantId, timezone: current.timezone },
        data: { timezone: updated.timezone },
      });
      diff.jobScheduleTimezones = { from: current.timezone, to: `${updated.timezone} (${moved.count} schedules)` };
    }

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "company.update",
      recordType: "Tenant",
      recordId: ctx.tenantId,
      diff,
    });

    return toCompany(updated, legalEntityCount);
  });
