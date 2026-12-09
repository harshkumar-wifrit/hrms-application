// Reconciles ONE company with the shared system standard. Dry run unless --apply is given.
//
//   npm run tenants:reconcile -- --tenant=<slug|id>                              (dry run, writes nothing)
//   npm run tenants:reconcile -- --tenant=<slug|id> --apply --operator=<platform admin email>
//
// There is deliberately no "all companies" option: each company is reconciled by name, after its dry-run report has
// been reviewed. See modules/tenants/system-reconcile.ts for what is and is not changed.
import "../lib/load-env.js";
import { AppError } from "../lib/errors.js";
import { formatReconcileReport, reconcileTenant } from "../modules/tenants/system-reconcile.js";
import { platformPrisma } from "../lib/prisma.js";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const hit = args.find((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));
  if (!hit) return undefined;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : "true";
};

const tenant = flag("tenant");
const apply = flag("apply") === "true";
const operatorEmail = flag("operator");

async function main(): Promise<void> {
  if (!tenant || tenant === "true") {
    throw new AppError(400, "VALIDATION_ERROR", "Name one company with --tenant=<slug or id>. Reconciling all companies at once is not supported.");
  }
  const report = await reconcileTenant(tenant, { apply, operatorEmail });
  console.log(formatReconcileReport(report));
  if (!apply) console.log("\nDry run. Re-run with --apply --operator=<platform admin email> to write the additions above.");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await platformPrisma.$disconnect();
  });
