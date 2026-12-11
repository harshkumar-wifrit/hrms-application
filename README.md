# HRMS

Multi-tenant HRMS SaaS — biometric attendance, Core HR, leave & reports, sold module by module.

See [`context/project-overview.md`](context/project-overview.md) for the full product spec, [`context/coding-standards.md`](context/coding-standards.md) for conventions, and [`CLAUDE.md`](CLAUDE.md) for AI-assistant guidance.

## Structure

```
apps/web/      Next.js (App Router) — presentation only
apps/api/      Express — all business logic (and the background-job worker)
packages/shared/  Types, Zod schemas and enums shared by both apps (src/ split by domain, index.ts is a barrel)
prisma/        Schema and migrations (one database, Postgres)
```

## Prerequisites

- **Node.js 24** — the version in [`.nvmrc`](.nvmrc); `package.json` `engines` says the same. Install it with `nvm install 24 && nvm use 24` (nvm-windows: `nvm install 24.15.0`, then `nvm use 24.15.0`), or `fnm install 24 && fnm use 24`.
- **Git**.
- Nothing else. The development Postgres (version 18) comes with `npm ci`; do not install PostgreSQL, pgAdmin or Docker separately.

The development setup uses these local ports: **3000** (web), **4000** (API) and **54328** (Postgres, `127.0.0.1` only).

## Setup

Do this once per machine. The setup creates your own `.env` files, generates every secret and database password on your machine, and creates and seeds your local database. Nothing is shared between developers.

```bash
git clone <repo-url> hrms-application
cd hrms-application
git checkout <your-branch>    # the branch you are working on
node -v                       # must print v24.x
npm ci                        # installs exactly the locked versions; also runs `prisma generate`
npm run setup:local
```

`npm run setup:local` does the following, in order, and stops with a message naming the cause if a step fails:

1. **Environment files.** Creates `.env` from `.env.example` and `apps/web/.env` from its template. It generates, with cryptographically secure randomness: the three database role passwords (`DATABASE_URL`, `DATABASE_URL_PLATFORM`, `DATABASE_URL_OWNER`), `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `FIELD_ENCRYPTION_KEYS`, `FIELD_HASH_KEY`, `SEED_PLATFORM_ADMIN_PASSWORD` and `STORAGE_SIGNING_SECRET`. It uses the local log email provider (no email is sent) and local document storage. No Neon, production or SMTP credentials are needed or written.
2. **Database.** Runs `npm run db:local -- start`: creates the embedded Postgres 18 on `127.0.0.1:54328`, creates the `hrms_dev` database, applies every migration, sets the `hrms_app` and `hrms_platform` role passwords (row-level security applies to `hrms_app`) and seeds the development data.
3. **Migrations.** Runs `npm run db:migrate:deploy`, so migrations added by a `git pull` are applied on every run.
4. **Application.** Runs `npm run dev` (web, API and background worker) and prints a summary once the web app and the API answer.

Running `npm run setup:local` again is safe. It never overwrites an existing `.env` value, never regenerates a credential, never resets or duplicates data, and only applies migrations that are still pending. Use `npm run setup:local -- --no-start` to do steps 1 to 3 without starting the application.

### Existing environment

- A complete `.env` is kept exactly as it is.
- If a value is still a `CHANGE_ME_…` placeholder and the local database does not exist yet, only that value is generated.
- If a value that the database was created with is missing or is still a placeholder, setup stops and names the variable (never its value). Restore the original `.env` from a backup, or run `npm run db:local -- reset` (deletes local data), then `npm run setup:local`.

### Signing in

- **Platform admin:** open <http://localhost:3000/login> and sign in with `SEED_PLATFORM_ADMIN_EMAIL` (`admin@example.com` unless you changed it). The password was generated for you and is stored as `SEED_PLATFORM_ADMIN_PASSWORD` in your `.env`. To read it, run `grep "^SEED_PLATFORM_ADMIN_PASSWORD=" .env` (Windows PowerShell: `Select-String "^SEED_PLATFORM_ADMIN_PASSWORD=" .env`). It is never printed by the setup, and must never be shared or committed.
- **Demo company** (`Acme Textiles`, created by the seed on a local database only). Synthetic demo accounts, all with the password `Demo@1234`:

  | Email | Role in the demo |
  |---|---|
  | `owner@acmetextiles.in` | Organization owner (recorded on the tenant as its owner; not an employee) |
  | `priya@acmetextiles.in` | Tenant admin (employee ACM-0001) |
  | `neha@acmetextiles.in` | HR (employee ACM-0002) |
  | `rahul@acmetextiles.in` | Manager (employee ACM-0010) |
  | `sanjay@acmetextiles.in` | Employee (employee ACM-0201) |

  The seed also creates the 15 demo employees, legal entity, departments, reporting lines, role assignments, shifts, leave types and background-job schedules. It creates no branch records: add branches from the organization structure screens if you need them. These are fixture data for local use only; the password is the one in [`prisma/seed.ts`](prisma/seed.ts).
- **Second factor:** `setup:local` writes `MFA_ENFORCEMENT=off` into your `.env` (the demo administrators have no authenticator enrolled, so with enforcement on they could not reach core HR). The platform admin's `/admin` screens still need a factor when enforcement is on. To test the second-factor flow locally, set `MFA_ENFORCEMENT=on` in your `.env` and restart `npm run dev`. `off` is refused in production.

### Generate your secrets (manual setup, only if `setup:local` cannot run)

The setup does this for you. If you ever need to do it by hand, copy `.env.example` to `.env`, then replace every `CHANGE_ME_…` value. Each generated value must differ from every other one:

```bash
# JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, FIELD_HASH_KEY: run once per value (three different outputs)
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

`FIELD_ENCRYPTION_KEYS` is the prefix `v1:` followed by one more 32-byte value. For the database passwords and `SEED_PLATFORM_ADMIN_PASSWORD`, generate values without characters that break a URL:

```bash
node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
```

Use the same database password in the matching place of each URL. Keep the hosts as `127.0.0.1`, the port `54328` and the database `hrms_dev`; `db:local` refuses anything else. `apps/web/.env` needs only `NEXT_PUBLIC_API_URL=http://localhost:4000`.

## Daily development

```bash
npm run dev
```

This starts the local database if it is stopped, then the web app (<http://localhost:3000>), the API (<http://localhost:4000>) and the background-job worker, all in one terminal. Later runs only start.

Stop the three processes with Ctrl+C. The database keeps running; stop it with `npm run db:local -- stop`.

| Command | Does |
|---|---|
| `npm run db:local -- status` | Shows whether the local database is running, and its version. |
| `npm run db:local -- stop` | Stops the local database. |
| `npm run db:local -- reset` | Deletes the local database and rebuilds it from scratch. **Deletes local data.** |
| `npm run test` | Unit tests, every workspace. |
| `npm run test:integration` | Real-Postgres integration tests (its own temporary database on port 54329, not yours). |
| `npm run lint` | Type-check and lint. |
| `npm run build` | Production build of every workspace. |

## Pulling new code

```bash
git pull
npm ci                          # only if package-lock.json changed (also runs `prisma generate`)
npm run setup:local             # applies new migrations, starts the database if needed, then starts the app
```

To bring the database up to date without starting the application, run `npm run db:migrate:deploy` instead; `npm run dev` does not apply migrations on its own once the database is set up. Run `npm run db:seed` after pulling if the seed changed; it is idempotent. If a new variable is needed locally, `npm run setup:local` adds it to your `.env` when it is missing (generated, or its local default) and changes no other value. A variable that is new to `.env.example` but optional is not added; copy it from the template yourself if you need it.

## Scripts

| Command | Does |
|---|---|
| `npm run setup:local` | First-time onboarding and safe re-run: environment files, database, migrations, then `npm run dev` (`-- --no-start` to stop before starting) |
| `npm run dev` | Starts the local database, then web, API and worker |
| `npm run worker` | The background-job worker alone |
| `npm run db:migrate` | Creates and applies a new migration after you change `prisma/schema.prisma` (`prisma migrate dev`) |
| `npm run db:migrate:deploy` | Applies existing migrations (`prisma migrate deploy`) |
| `npm run db:seed` | Re-runs the seed (idempotent) |
| `npm run db:studio` | Prisma Studio |
| `npm run build` | Builds `packages/shared`, then both apps |
| `npm run test` | Runs tests in every workspace that has them |
| `npm run lint` | Lints every workspace that has a lint script |

## Troubleshooting

- **"Node.js 24 is required"** — `setup:local` needs Node 24 (see [`.nvmrc`](.nvmrc)). Switch version, open a new terminal, and run it again.
- **"Port 3000 (or 4000) is already in use"** — `npm run dev` is probably still running. Stop it with Ctrl+C, then run `npm run setup:local` again. Otherwise find the process (Windows: `netstat -ano | findstr :3000`) and stop it, or change `API_PORT` in `.env`. To run the web app on another port, set `PORT` for `npm run setup:local` and `npm run dev`, and set `WEB_ORIGIN` in `.env` to the same address (for example `http://localhost:3100`), or the API refuses the browser.
- **"Port 54328 … is already in use by something that is not the development database"** — another Postgres is on that port. Stop it, or move all three `DATABASE_URL*` values to another port together.
- **"these .env values are missing or still placeholders, and the local database was created with other ones"** — `setup:local` refuses to change credentials that already created your database. Restore your original `.env`, or run `npm run db:local -- reset` (deletes local data) and then `npm run setup:local`.
- **"The local database already exists, but there is no .env"** — the credentials that created the database are gone. Restore `.env` from a backup, or reset as above.
- **"Cannot log in to the development database … changing them in .env afterwards has no effect"** — the database passwords were fixed when `apps/api/.dev-db` was first created. Restore the original values in `.env`, or run `npm run db:local -- reset` (deletes local data).
- **"still contain a CHANGE_ME placeholder"** — only in a hand-made `.env`: run `npm run setup:local`, or replace the named variables yourself.
- **A Zod error that names `NEXT_PUBLIC_API_URL` when the web app starts** — `apps/web/.env` is missing, or the value is not a full URL such as `http://localhost:4000`. Run `npm run setup:local`.
