# Definition of Done, environments, CI/CD, testing and production checklist

Status: PROPOSED. Applies from Sprint 1 to both tracks (A: production stability, B: functional development).

## 1. Definition of Done (feature)

A feature is DONE only when all of these hold:
1. Its PRD acceptance criteria are satisfied, and the criteria are traced to tests by requirement ID.
2. Backend implementation is complete.
3. Frontend implementation is complete where required (the UI exists and calls the real API).
4. Database integration works against the migrated schema.
5. Authentication and authorisation are correct, enforced on the server, and covered by a test per role that matters.
6. Tenant isolation is maintained, with a cross-tenant test for each new endpoint.
7. Business validation works, including the error paths.
8. Error handling is complete (no raw errors reach the user; correlation id present).
9. Audit logging is written in the same transaction as the change, where the PRD requires it.
10. Notifications are integrated where the PRD requires them.
11. Unit tests pass.
12. Integration tests pass.
13. The relevant end-to-end test passes (once the E2E framework exists; see section 5).
14. Existing functionality passes regression tests.
15. Relevant documentation is updated (API description, decision log if a judgement was made).
16. Requirement traceability is updated (prd-traceability-authoritative.md and progress-tracker.csv).
17. No critical or high security finding is open against the change.

Two statuses are kept separate:
- DEVELOPMENT COMPLETE: items 1 to 17 hold in the development environment.
- DEPLOYED: the change has passed staging and the release gates and is live.

A feature is never marked complete because its code exists. The status must cite the test run and the file that proves it.

## 2. Environments

| Environment | Purpose | Database | Data | Deploy trigger |
|---|---|---|---|---|
| Development | Local work | Embedded Postgres 18 on 127.0.0.1 (npm run dev) | Synthetic demo data (seed) | Any local run |
| Test (automated) | CI runs | Embedded Postgres started by the test runner (no secrets) | Synthetic test fixtures | Every push and pull request |
| Staging | Release rehearsal and UAT | Dedicated database (Neon branch or separate instance) with production configuration | Synthetic or anonymised only | Merge to the release branch |
| Production | Live | Production database with backups and point-in-time recovery | Real company data | Manual approval only |

Rules:
- Production credentials never appear in CI, in the repo, or in tests.
- Automated tests refuse any database that is not a test database (existing guards in the integration harness).
- No production data is used for automated testing or the demo seed.

## 3. Branches, pull requests and CI/CD

Branching:
- `main` is the stable branch.
- Work happens on `feature/<name>` or `fix/<name>` branches, one spec per branch (existing convention, CLAUDE.md).
- The current branch `harsh` holds uncommitted Spec 39 schema changes. These are preserved; they move to a feature branch only with owner approval.

Pipeline (see .github/workflows/ci.yml, added 23 Nov, not yet executed on GitHub):
1. Quality job: npm ci, npm run lint, npm run test, npm run build.
2. Integration job (after quality): npm run test:integration against the embedded test database.

Planned additions (Sprint 1 to 4):
3. Dependency scanning and secret scanning on every pull request (B-12, §13-DEV).
4. Staging deploy on merge to the release branch, with migrations applied by `npm run db:migrate:deploy`, never by `db:migrate`.
5. Production deploy only by manual approval, after the staging gates pass.

Deployment prerequisites (blocked until decided; see blocker register): hosting target (B-02), secrets manager (B-05), S3 bucket (B-04), SMTP (B-03), scanner (B-01).

## 4. Migration safety

- Schema changes go through `prisma migrate dev` locally and are committed as migration files.
- Production applies migrations only with `npm run db:migrate:deploy` (prisma migrate deploy), after a backup and a rehearsal on a production-shaped copy.
- Changes are backward compatible: expand, deploy code, then contract in a later release. No column or table is dropped in the release that stops using it (PRD section 14).
- Each migration has a documented rollback. Where a rollback is impossible (data already written), the release plan says so and requires a backup restore procedure.
- The schema owner role is used only for migrations, never by the running application (existing RLS design).

## 5. Testing strategy

| Level | Scope | Tooling today | Gap |
|---|---|---|---|
| Unit | Calculation, validation, permission logic | Vitest, 82 API files, 12 web files (1,301 and 126 tests passed in review) | None blocking |
| Integration | Database constraints, RLS, queue jobs, module interfaces | Vitest with embedded Postgres, 22 files (1,015 passed in Sprint 1 run) | Not in CI until the workflow runs |
| Contract | API description matches routes | openapi.test.ts | None blocking |
| End-to-end | Top user journeys through the real UI | None | No framework; add Playwright in Sprint 3 for the critical journeys |
| Security | Authorisation matrix, tenant isolation, dependency and secret scanning | Authorisation and RLS tests exist; no scanners | Scanners in CI; penetration test before go-live (B-12) |
| Performance | Read and write targets, attendance burst | None | Load test in Sprint 4 against staging |
| Accessibility | WCAG 2.2 AA on critical screens | None | Automated checks plus manual keyboard review in Sprint 4 |
| Domain verification | Payroll, statutory, leave, attendance results | None (modules not built) | Required before those modules are enabled |
| Backup and restore | Restore to a test environment and integrity check | None | Procedure in Sprint 1; rehearsal in Sprint 4 (B-07) |

Critical E2E journeys for the first release (to be automated in Sprint 3):
1. Sign in with password and MFA, sign out.
2. HR creates an employee, edits a section, views history.
3. Employee profile change submitted, approved by manager, notification received.
4. Document uploaded, scanned, downloaded by an authorised user; denied to an unauthorised user.
5. Role change by an admin, effective on the next request, audited and notified.
6. Platform admin creates a tenant and enables a module.

Known test-quality issues to fix:
- Integration run leaves two Vite servers open after completion (B-09).
- Lint-boundary test has a 5-second default timeout and failed once under parallel load (passes alone).
- Tests that exist are not evidence of a pass. Each release status cites a fresh run.

## 6. Production readiness checklist

Security
- [ ] Production document scanner configured and tested (B-01)
- [ ] Secrets stored in a managed secrets store; rotated; minimum length enforced (B-05)
- [ ] Seed does not create demo data in production (done in code; verify)
- [ ] Rate limits shared across instances (B-06)
- [ ] TLS 1.2 or higher on all public and internal connections (§13-SEC-4, unverified)
- [ ] Penetration test complete with critical and high findings closed (B-12)
- [ ] Cookie domain and SameSite settings verified on the real domains

Data
- [ ] Backups enabled; restore rehearsed; RPO and RTO recorded (B-07)
- [ ] Migrations rehearsed on a production-shaped copy; rollback documented (B-11)
- [ ] Retention job dry run approved (AU-12, D-6)

Operations
- [ ] Worker process deployed and healthy (/health/worker)
- [ ] Structured logging with correlation ids (B-13)
- [ ] Error monitoring and alerts for failed jobs, failed email, failed scans, health checks (B-13)
- [ ] Runbook for incidents and rollback written

Delivery
- [ ] CI green on the release branch, including integration tests
- [ ] Staging matches production configuration
- [ ] Owner sign-off recorded (sprint-plan release verification)

Functional
- [ ] Every release item has DEVELOPMENT COMPLETE status with evidence
- [ ] Modules not in the release are hidden in navigation and rejected by the API
- [ ] Internal UAT completed by company HR users, with defects closed or accepted

## 7. Rollback strategy

- Code: redeploy the previous release build. The database is backward compatible by design, so code rollback does not require a schema rollback.
- Schema: applied only through forward migrations. If a migration must be reversed, restore from the pre-release backup, which is why backup verification is a release gate.
- Feature exposure: disable a module through tenant module subscriptions, which the API already enforces, without redeploying.
- Communication: a rollback note goes to internal users with the affected modules named.
