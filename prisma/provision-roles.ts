// `npm run db:provision-roles` — sets the passwords of hrms_app / hrms_platform (spec 23) from
// DATABASE_URL and DATABASE_URL_PLATFORM, through DATABASE_URL_OWNER. Run after the RLS migration.
import "dotenv/config";
import { provisionRoles } from "../apps/api/src/lib/provision-roles.js";

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See .env.example.`);
  return value;
};

async function main() {
  await provisionRoles({
    ownerUrl: required("DATABASE_URL_OWNER"),
    appUrl: required("DATABASE_URL"),
    platformUrl: required("DATABASE_URL_PLATFORM"),
  });
  console.log("hrms_app and hrms_platform passwords set from DATABASE_URL and DATABASE_URL_PLATFORM.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
