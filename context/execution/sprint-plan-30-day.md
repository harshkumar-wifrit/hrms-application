# 30-day sprint plan and release target (Nov 23 to Dec 23, 2026)

Status: PROPOSED. Not yet approved by the product owner. No production deployment is authorised by this document.

## Planning assumptions (to replace with measured velocity after Sprint 1)

- Team: one lead engineer with AI-assisted development. Team size was not provided; this is an assumption.
- Capacity: about 5 focused working days per week. Sprint capacity is planned at roughly 25 story points, reduced for any day spent on blocked external decisions.
- Story points are relative estimates, not commitments. Sprint 1 measures velocity; Sprint 2 onward plans from it.
- Dates are calendar dates. Release gates, not dates, decide what ships (PRD section 18, decision D-11).

## What the 30 days can and cannot deliver

The PRD has about 520 traceability rows. Of the 326 rows keyed by a PRD identifier, 58 rows are complete and 97 partial (code-level evidence, not yet end to end). Phases 2 to 6 contain most of the remaining work, including attendance, leave, payroll and statutory compliance.

Within 30 days a safe release can cover Phase 1 (foundation) at most, deployed for internal company use. It cannot deliver payroll, attendance or leave, and must not expose partial modules to customers. Those stay in the backlog for later releases, as the PRD requires.

## Sprint 1: Nov 23 to Nov 29, production foundation (Wave 0)

Goal: a verifiable foundation for the features already built, with the production blockers that do not need a business decision either fixed or documented.

Completed on day 1 (see progress-log.md for evidence):
- Integration suite run in the isolated embedded test database: 22 of 22 files, 1,015 tests passed, 31 todo, exit 0.
- Seed script: demo tenant and demo users now created only against a local database, or when SEED_DEMO_DATA=true is set. Reviewed, not yet executed.
- Root script db:migrate:deploy added (prisma migrate deploy), so production can apply migrations without the dev-only command.
- CI workflow added at .github/workflows/ci.yml (lint, unit tests, build, integration). Not yet run on GitHub.
- Security-tab item from the earlier review is a false positive; see progress-log.md.

Remaining Sprint 1 items (non-destructive, no business decision needed):
- W0-4: Verify and document the Settings Security tab and lockout items found in review (decide with evidence; no change if not reproduced).
- W0-3: Fix the Vite servers that stay open after the integration run (causes a hang warning; a CI risk).
- Run the web build (npm run build) and record the result.
- Record the decisions and blockers in blocker-and-risk-register.md.

Blocked in Sprint 1 (need owner decisions; see blocker register): production virus scanner (B-01), hosting target (B-02), SMTP provider (B-03), S3 provisioning (B-04), secret rotation (B-05), shared rate-limit store (B-06), backup and restore procedure (B-07).

Sprint 1 acceptance: integration suite green in the isolated database; CI file validated; seed guard reviewed; migrate-deploy script present; blocker register approved by owner.

## Sprint 2: Nov 30 to Dec 6, complete Phase 1 critical workflows

Goal: an approval workflow that works end to end, through the UI, with one real consumer.

Scope in priority order:
1. Spec 39 approval chain configuration (APR-001, HRO-003 basic form, UF-H preview). The uncommitted schemas in packages/shared/src/approvals.ts are preserved and reused. Build on publishApprovalChain (apps/api/src/lib/approvals/chains.ts:55).
2. Spec 40 self-service requests (EMP-004) as the first production approval consumer: employee profile change routed through approval. Depends on item 1.
3. Approval inbox and decision screens (MGR-001, SSP-002, APR-005, APR-006). The API routes exist; the UI does not.
4. Notification triggers for the approval flow (NT-01, NT-02, NT-03, NT-04).
5. Spec 41 bulk import with preview (PLT-009, AC-08) if capacity remains; otherwise move to Sprint 3.

Preserved, not recreated: the approval engine, routing, SLA scan, delegation, DB immutability triggers, audit.

Blocked in Sprint 2 until decided: Conflict 3 (approval fallback). The fallback behaviour is coded as HR then Super Admin; the PRD says HR. Spec 39 can be built without changing it, but the decision must be recorded before release.

Sprint 2 acceptance: a request submitted from the employee profile reaches the manager's inbox, can be approved, sent back, rejected with a comment, or delegated; each step writes audit and notification rows; tenant isolation tests cover the new endpoints.

## Sprint 3: Dec 7 to Dec 13, release candidate and Phase 1 completion

Goal: a stable release candidate for Phase 1, plus optional Phase 2 pilot work if Sprints 1 and 2 finish on time.

Scope:
1. Remaining release-critical Phase 1 items: bulk import (PLT-009) if not done in Sprint 2; directory paging (EMP-003); duplicate check on phone at create (EMP-006); official email uniqueness only after decision D-10 and the employee-assignment decision (see decision-proposals.md, Proposal 2).
2. Phase 1 notifications needed by implemented flows.
3. Scheduled compliance jobs: retention dry run (AU-12), quarterly access review reminder (RULE-7), backup verification (AU-16).
4. Optional Phase 2 pilot work, only if the prerequisites are met: attendance foundation (W2-1: shift and holiday master data, attendance policy type). No punch ingestion in this sprint.

Sprint 3 acceptance: release candidate build passes all gates in definition-of-done-and-delivery.md; no critical or high security finding open.

## Sprint 4: Dec 14 to Dec 20, integration, testing and stabilisation

Goal: no new features. Fix only release-blocking defects.

Scope:
1. Full regression run: unit, integration, web tests, lint, build.
2. Critical end-to-end tests (login with MFA, employee create and history, approval submit and decide, document upload and download after scan, notification delivery).
3. Tenant isolation verification across the new endpoints.
4. Document upload and download verification in staging with the chosen scanner (B-01).
5. Background worker tests: job retry, dead letter, replay.
6. Backup and restore exercise on a staging copy, not production (B-07).
7. Load check against the write and read targets in PRD section 14 (measured, not assumed).
8. Accessibility check on login, employees, approvals and settings (WCAG 2.2 AA spot check).
9. Internal user acceptance testing with company HR users on staging.

Sprint 4 acceptance: every release-gate item in definition-of-done-and-delivery.md has evidence, or is listed as a known limitation approved by the owner.

## Release verification: Dec 21 to Dec 23

1. Production readiness review against the checklist.
2. Security sign-off (owner).
3. Migration verification on a production-shaped copy; rollback rehearsal.
4. Deployment rehearsal on staging with the production configuration.
5. Monitoring and alert verification.
6. Final smoke test.
7. Internal company pilot rollout (not external customers).
8. Go or no-go decision by the product owner on Dec 23.

Deploy only functionality that passes every gate. Unfinished modules stay hidden through tenant module subscriptions and backend authorisation.

## Post-release

Sprints continue in two-week cadence after the first release, following development-roadmap.md waves 2 to 6. Each sprint keeps the Definition of Done and updates prd-traceability-authoritative.md and progress-tracker.csv in the same change.
