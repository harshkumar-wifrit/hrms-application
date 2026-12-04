# Phase 1 Gate — Verification, CI, Baseline, Docs Reconciliation

## Overview

PRD §18: phases are gates with named criteria, not dates. Phase 1's completion criteria are *"employees imported with history, roles enforced by tests, audit log complete for the sensitive actions in section 13, performance baseline recorded."* This spec adds no features; it proves the criteria, builds the automation the PRD expects (§14 CI/CD, §17 release gates), and brings the older documents in line with the code. Phase 2 does not start until this is green.

**Implements:** PRD §18 Phase 1 completion criteria, §17 release gates and test levels, §13 "Secure development" (dependency/secret scanning, threat model), §14 measurable NFRs (baseline), AC-01 … AC-03 (final verification), AC-08.
**Depends on:** 22 – 41

## Requirements

### 1. Authorization matrix tests (PRD §17 area 3)

- Encode PRD §7's table as a fixture (`prd-matrix.fixture.ts` in `apps/api/src/test-support/fixtures/`: role × resource → letters + scope). A generated suite asserts, for every role template in `lib/access/role-templates.ts` × the permissions that exist, that the template **matches the fixture** (any intentional deviation is a named, documented exception) and that routes allow/deny accordingly, including field-level and scope rules and every segregation-of-duties conflict.
- The PRD's cross-cutting criteria are explicit tests named `AC-01 … AC-10` (those whose modules exist in Phase 1: AC-01, 02, 03, 04, 06 (integration outage with the email provider down), 08; the rest are listed "n/a until Phase 2/3").

### 2. Audit completeness check (PRD §13)

- A test lists every mutation route and asserts it writes an audit row, for the sensitive classes the PRD names: **pay, roles, bank details, statutory identifiers, policies** (the ones that exist: roles, bank, statutory, policies, approvals chains, delegations, MFA, documents). A route missing from both the audited and the explicit "not audited, because…" lists fails the suite.

### 3. Performance baseline (PRD §14 / D-8)

- A repeatable script (e.g. autocannon/k6, devDependency, pinned) against a seeded 500-employee, 2-entity tenant measuring: read API p95 (target < 500 ms), write API p95 (< 1.5 s), dashboard-equivalent page first content (< 2 s), 1,000 concurrent sessions design load (ramp to a documented fraction). Results recorded in `context/perf-baseline.md` with date, commit, database size and hardware. Misses are logged with a plan; Phase 1 does not fail on a miss, it fails on *not measuring*.
- Also records the added cost of RLS (spec 23) and the per-request role resolution (spec 25).

### 4. CI pipeline (PRD §14 "Automated pipeline")

- `.github/workflows/ci.yml`: install → lint → `npm run test` → `npm run test:integration` (Neon test branch via secret) → build → `npm audit --omit=dev` (fail on high/critical) → secret scanning (gitleaks). Runs on every PR and push to `main`. A second workflow documents deploy steps (migrate-deploy before app start) without deploying anything yet.
- Branch protection settings are listed in the PR description for the owner to apply (not something code can set).

### 5. Security review and threat model (PRD §13, §17)

- `context/threat-model-phase1.md`: assets, trust boundaries, abuse cases for tenant isolation, role escalation, token theft, file upload, import, notification/email injection, and the mitigations/tests that cover each; reviewed with `security-review` on the branch diff.
- An explicit list of the PRD's **P1 security items not yet built** (security monitoring alerts, incident-response plan, third-party pen test before the first customer go-live) with owners — they gate Phase 3, not Phase 1.

### 6. Data and import acceptance

- End-to-end run on a realistic 300-employee, 2-entity, 3-branch CSV (with history and deliberate bad rows): import → reconciliation → as-of report → role assignment → policy publish. Recorded in `context/phase-1-acceptance.md` with the PRD criterion each step proves. Backup/restore rehearsal of the Neon branch is noted (PRD gate "restore rehearsed"); the scheduled weekly verification (AU-16) is an ops item listed, not built.

### 7. Documents reconciled (guardrail #19)

- Rewrite `project-overview.md` §2 (roles → PRD templates), §3 (scope: out-of-scope list now matches the PRD), §4 (data model: only a pointer to `schema.prisma` plus the invariants), §5, §9 (roadmap = PRD phases), §10 (decisions PRD-1…5 and the ones taken during 22–41), §11 (guardrails: RLS, JWT-role-without-authority). `coding-standards.md`: new-model checklist (RLS item), integration testing, field protection, jobs, notifications.
- `prd-traceability.md`: every Phase 1 ID marked Done/Partial/Deferred with spec and test file (a script verifies each listed test file exists and names the ID). Remaining Partial/Deferred items carry a reason and a phase.
- `CLAUDE.md` "Project status" updated.

## Notes

- A failing gate item is fixed in its own `fix/` branch or logged with a reason; this spec only closes when the PRD criteria are demonstrably met.
- The PRD's Phase 1 *risks* are checked here: workflow engine over-building (compare delivered scope against 37–40) and an employee model that cannot express effective-dated change (spec 35 tests).

## Testing

1. Matrix suite: change one grant in a template → the suite fails naming role/permission; revert → green
2. Add an unaudited mutation route → the audit-completeness test fails naming it
3. Perf script runs twice with comparable numbers; baseline file filled with real measurements
4. CI runs green on a PR; a deliberately failing test, a high-severity dependency, and a planted fake secret each fail the pipeline
5. Acceptance run completes; reconciliation totals match the CSV; as-of report correct
6. `prd-traceability.md` verification script passes (every Done row has an existing test file containing its ID)
7. Docs grep: no remaining `super_admin` (platform), five-fixed-roles, or "attendance-only" statements contradicting the PRD in the living docs
8. `npm run test`, `test:integration`, `lint`, `build` pass; `prisma migrate status` clean
