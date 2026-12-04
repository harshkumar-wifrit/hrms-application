import { randomBytes } from "node:crypto";
import { ownerPrisma } from "./owner-prisma.js";

/**
 * Failure injection with a throwaway Postgres trigger, so the *real* transaction code runs and then
 * really fails. Scoped to one actor id, so other test files running at the same time are unaffected;
 * always dropped again.
 *
 *  - "on-insert": the audit INSERT itself raises → the mutation before it must roll back.
 *  - "at-commit": a deferred constraint trigger raises when the transaction commits, i.e. *after* both
 *    the mutation and the audit insert succeeded → both must roll back.
 */
export type Injection = "on-insert" | "at-commit";

export const withFailingAudit = async (actorUserId: string, injection: Injection, run: () => Promise<void>): Promise<void> => {
  const id = randomBytes(6).toString("hex");
  const fn = `fail_audit_${id}`;
  const trigger = `fail_audit_trg_${id}`;

  await ownerPrisma.$executeRawUnsafe(
    `CREATE FUNCTION ${fn}() RETURNS trigger AS $$
     BEGIN
       IF NEW."actorUserId" = '${actorUserId}' THEN RAISE EXCEPTION 'injected audit failure'; END IF;
       RETURN NEW;
     END; $$ LANGUAGE plpgsql`,
  );
  try {
    await ownerPrisma.$executeRawUnsafe(
      injection === "on-insert"
        ? `CREATE TRIGGER ${trigger} BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION ${fn}()`
        : `CREATE CONSTRAINT TRIGGER ${trigger} AFTER INSERT ON "AuditLog" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
    );
    await run();
  } finally {
    await ownerPrisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON "AuditLog"`);
    await ownerPrisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${fn}()`);
  }
};
