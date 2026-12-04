import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";

// Two database roles, two clients, no default (spec 23). Every import is a deliberate choice:
//
//   appPrisma       connects as `hrms_app` (DATABASE_URL). Row-level security applies to it, so it sees
//                   nothing unless `app.tenant_id` is set in the same transaction. Only `tenant-scope.ts`
//                   (which sets it) and the integration tests may import it — tenant code uses
//                   `tenantPrisma` / `tenantTransaction` from there.
//   platformPrisma  connects as `hrms_platform` (DATABASE_URL_PLATFORM). BYPASSRLS, so it can cross
//                   tenants — for login, /admin/*, /iclock/*, workers and the seed ONLY. The ESLint
//                   `no-restricted-imports` rule in eslint.config.mjs keeps it out of tenant modules.
//
// Migrations run as the schema owner (DATABASE_URL_OWNER) through the Prisma CLI, never through here.
// Every tenant request now starts with a transaction (the gate's `tenantTransaction`), so the time Prisma
// allows to *start* one matters: its 2 s default includes opening a brand-new pooled connection, which on
// Neon's pooler (TLS + SCRAM over a long round trip) can take longer — a cold pool then fails with P2028.
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

// Connections per client pool. Unset keeps the driver default (10), so nothing changes unless the setting is given.
// Spec 42 §3 concurrency work measures this knob; it does not change any query, role or tenant guard.
const parsePoolMax = (raw: string | undefined): number | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error("DATABASE_POOL_MAX must be an integer from 1 to 100.");
  return value;
};
const POOL_MAX = parsePoolMax(process.env.DATABASE_POOL_MAX);

const createClient = (connectionString: string | undefined): PrismaClient =>
  new PrismaClient({
    adapter: new PrismaPg(POOL_MAX === undefined ? { connectionString } : { connectionString, max: POOL_MAX }),
    transactionOptions: TRANSACTION_OPTIONS,
  });

export const appPrisma = createClient(process.env.DATABASE_URL);

export const platformPrisma = createClient(process.env.DATABASE_URL_PLATFORM);
