// A transaction for an auth event about ONE account, which may or may not belong to a tenant.
//
// Sign-in, recovery and session changes start before (or without) a tenant context: the account is found by its email
// with `platformPrisma`, and only then is its tenant known. From there the work must run the way every other tenant
// write does — inside that tenant's transaction, so the audit row, the notice and the change commit together and row-level
// security applies. A platform admin has no tenant, so theirs runs on the platform client and cannot raise a notice
// (`notify()` is tenant-only); that is the one difference callers see, as `tenantTx === null`.
import type { Prisma } from "../../generated/prisma/client.js";
import { platformPrisma } from "../prisma.js";
import { runWithTenantContext, tenantTransaction, type TenantTransactionClient } from "../tenant-scope.js";

export type AuthTransaction = {
  /**
   * For the plain reads and writes (`user`, `refreshToken`, `passwordResetToken`, `auditLog`). For a tenant account
   * this IS the tenant transaction — typed as the base client because the two share these delegates' call shapes.
   */
  db: Prisma.TransactionClient;
  /** The tenant transaction, for `notify()`. Null for a platform admin. */
  tenantTx: TenantTransactionClient | null;
  tenantId: string | null;
};

/** An already-open tenant transaction, seen as an auth scope — for a settings route that sends an invite. */
export const authScopeOf = (tx: TenantTransactionClient, tenantId: string): AuthTransaction => ({
  db: tx as unknown as Prisma.TransactionClient,
  tenantTx: tx,
  tenantId,
});

export const inAuthTransaction = <T>(tenantId: string | null, fn: (scope: AuthTransaction) => Promise<T>): Promise<T> =>
  tenantId
    ? runWithTenantContext(tenantId, () => tenantTransaction((tx) => fn(authScopeOf(tx, tenantId))))
    : platformPrisma.$transaction((tx) => fn({ db: tx, tenantTx: null, tenantId: null }));
