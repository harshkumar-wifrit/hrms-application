// The test database's owner connection (DATABASE_URL_OWNER, set by setup-env.ts). It bypasses row-level
// security and holds every privilege, so a test can seed tenant B while acting as tenant A, snapshot a
// table to prove a request changed nothing, and clean up append-only tables the app roles cannot delete
// from. It is never what the app under test uses — that is `tenantPrisma` / `platformPrisma`.
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";

export const ownerPrisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL_OWNER }) });

type LedgerTable = "AuditLog" | "PunchLog" | "UserPermissionOverride" | "LeaveLedgerEntry";

// Spec 78: override history is append-only the same way (its row trigger refuses DELETE for every role).
const LEDGER_TRIGGERS: Record<LedgerTable, string> = {
  AuditLog: "audit_log_immutable",
  PunchLog: "punch_log_immutable",
  UserPermissionOverride: '"UserPermissionOverride_guard_row"',
  LeaveLedgerEntry: "leave_ledger_immutable",
};

/**
 * Removes ledger rows from a test database (spec 28 made AuditLog and PunchLog immutable even for the owner, by
 * a row trigger). The only way past it is the one a person would have to take: disable that one trigger, delete,
 * enable it again — all in one transaction, so a failure leaves the trigger on. `lock_timeout` matters: the ALTER
 * needs a lock that conflicts with every in-flight insert, and while it waits it blocks all NEW inserts into the
 * table behind it — so one stuck session elsewhere would otherwise freeze every test. Failing after 5 s is the lesser harm. Test cleanup only; nothing in the
 * app does this, and the app roles could not (no DELETE right, and no right to ALTER the table).
 */
export const deleteLedgerRows = async (
  table: LedgerTable,
  remove: (tx: Pick<typeof ownerPrisma, "auditLog" | "punchLog" | "userPermissionOverride" | "leaveLedgerEntry">) => Promise<unknown>,
): Promise<void> => {
  const trigger = LEDGER_TRIGGERS[table];
  await ownerPrisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER ${trigger}`);
      await remove(tx);
      await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER ${trigger}`);
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
};
