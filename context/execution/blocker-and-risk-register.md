# Production blocker, decision and risk register

Status: PROPOSED. Owners and dates need confirmation by the product owner.

## A. Production blockers (must be closed before any production deployment)

| ID | Blocker | Why it blocks | Owner | Needed by | Status |
|---|---|---|---|---|---|
| B-01 | Production virus scanner not chosen | apps/api/src/lib/storage/virus-scanner.ts refuses both scanners in production, so every production upload quarantines and nothing can be downloaded (DOC-001, §13-SEC-7) | Owner (vendor choice) | Sprint 1 | OPEN, decision needed |
| B-02 | No hosting or deployment configuration in repo | CLAUDE.md names Vercel (web) and Railway or Render (api), but the repo has no deployment files; no Dockerfile, no worker process definition (§14 deployment) | Owner and engineering | Sprint 1 | OPEN, decision needed |
| B-03 | SMTP provider and credentials not chosen | Production email uses SMTP_URL; without it the API refuses to start in production (env.ts). Notifications cannot leave the system (NTF-001, NTF-005) | Owner | Sprint 1 | OPEN, decision needed |
| B-04 | S3 bucket not provisioned; bucket policy and encryption only in docs | Documents need a private bucket with block-public-access, default encryption, and IAM scoped to tenants/* (context/coding-standards.md:144) (DOC-001, §13-SEC-5) | Owner and engineering | Sprint 1 | OPEN |
| B-05 | JWT secrets are 27 and 28 characters in the local .env | No minimum length is enforced in code (env.ts). Rotating to 32+ characters is required before a length check is added. Existing sessions are invalidated on rotation. | Owner (rotation), engineering (check) | Sprint 1 | OPEN |
| B-06 | Rate limits are per process | With more than one API instance, limits multiply and reset on restart (§12-20). A shared store is needed before scaling beyond one instance. | Owner (store choice) | Sprint 2 | OPEN, decision needed |
| B-07 | No backup configuration or restore procedure in repo | Release gate requires a restore rehearsed within the last quarter (PRD section 17) and RPO 15 minutes and RTO 4 hours (§14-REC-1, §14-REC-2) | Owner and engineering | Sprint 1 (procedure), Sprint 4 (rehearsal) | OPEN |
| B-08 | No CI pipeline ran before this plan | Quality gates were not enforced on merges. The workflow file exists (.github/workflows/ci.yml) but has not run on GitHub. | Engineering | Sprint 1 | PARTLY DONE: file added, not yet executed |
| B-09 | Integration suite hangs after completing (two Vite servers stay open) | CI job may time out or report failure despite passing tests | Engineering | Sprint 1 | OPEN |
| B-10 | Seed script created demo data in any database | Fixed in code: demo data only against a local host or SEED_DEMO_DATA=true. Not yet executed. | Engineering | Sprint 1 | FIXED IN CODE, verification pending |
| B-11 | Production migration command missing | Fixed in code: db:migrate:deploy added. Migrations still need a rehearsal on a production-shaped copy. | Engineering | Sprint 4 | PARTLY DONE |
| B-12 | Penetration test and security sign-off | PRD section 13 requires an independent test before first go-live | Owner | Sprint 4 | OPEN |
| B-13 | Monitoring, alerting and structured logging | No logger, no metrics, no alert rules (§14-OBS-1, §14-OBS-2, §13-MON) | Engineering | Sprint 3 | OPEN |

## B. Decisions (business or architecture; not for engineering to finalise alone)

| ID | Decision | Proposal file | Blocks | Status |
|---|---|---|---|---|
| DEC-1 | Leave balance as ledger (PRD) vs stored balances (code) | decision-proposals.md, Proposal 1 | Leave build (Wave 2) | PROPOSED |
| DEC-2 | Employee assignment to one department, designation and branch at any date | decision-proposals.md, Proposal 2 | Employee data model, official email uniqueness | PROPOSED |
| DEC-3 | Approval fallback: HR Admin only | context/decisions-made.md, Spec 39 decision 39-1 | None; decision applied in routing | APPROVED 24 Nov 2026 |
| DEC-4 | Biometric devices (ATT-011): paused in repo (PRD-1) vs Phase 2 optional (PRD) | decision-proposals.md, Proposal 4 | Wave 2 attendance scope | Working decision PRD-1 exists; sign-off pending |
| DEC-5 | Which PRD copy is authoritative for the repo (context/prd/hrms-prd.md vs the PRD supplied on 23 Nov) | decision-proposals.md, Proposal 5 | Traceability and CI checks against the PRD | PROPOSED |
| DEC-6 | Proration method (D-4), payroll approval model (D-5), retention periods (D-6), minimum group size (D-9), headcount definition (D-10) | blocker-and-risk-register.md section B (this file) | Payroll (Wave 3), reports (Wave 2) | OPEN, needed before the dependent wave |
| DEC-7 | Recruitment build or integrate (D-7) | none yet | Recruitment (Wave 4) | OPEN |

## C. Risk register

| ID | Risk | Likelihood | Impact | Mitigation | Owner |
|---|---|---|---|---|---|
| RSK-1 | 30 days is not enough for PRD Phases 2 to 6 | High | High | Release scope limited to Phase 1 for internal use; everything else stays in backlog; no partial module exposed | Product owner |
| RSK-2 | Approval engine has no production consumer; first release may appear complete when it is not | High | Medium | Require end-to-end tests through the UI before marking approval items done | Engineering |
| RSK-3 | Document downloads fail in production because the scanner is not chosen | High | High | B-01 decision in Sprint 1; staging test with the chosen scanner in Sprint 4 | Owner |
| RSK-4 | Tests pass in the repo but integration suites are not in CI | Medium | High | W0-3 CI job; treat any unrun suite as unverified | Engineering |
| RSK-5 | Schema changes for DEC-1 and DEC-2 break existing data | Medium | High | Expand-then-contract migrations; reconciliation report; no destructive step in the release | Engineering |
| RSK-6 | Single engineer is a bottleneck and key-person risk | High | High | Documented plans, decision log, small reviewable changes | Owner |
| RSK-7 | Payroll correctness (when built) damages trust | Medium | High | Payroll not enabled for salary processing until PRD parallel-cycle validation passes (PRD section 18) | Product owner |
| RSK-8 | Unfinished modules reachable through API or direct URL | Medium | High | Backend authorisation and tenant module gates, not only navigation hiding | Engineering |
| RSK-9 | Secrets in local env files shared or leaked | Medium | High | Rotate (B-05); keep .env out of git (already in .gitignore); secrets manager before external customers | Owner |
| RSK-10 | Production data used in tests | Low | High | Test database only (embedded, or Neon test branch with explicit host allow-list); no production credentials in CI | Engineering |
| RSK-11 | Repo PRD copy and authoritative PRD diverge over time | Medium | Medium | DEC-5; one authoritative PRD file; traceability regenerated from it | Owner |
| RSK-12 | Existing traceability file (context/prd-traceability.md) reports 32 Done, which conflicts with the 58 complete in the new matrix | High | Medium | Keep the old file unchanged until owner approves a merge; see progress-log.md | Owner |
