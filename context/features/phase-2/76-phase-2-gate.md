# Phase 2 Gate — Pilot Month, Verification, Docs Reconciliation

## Overview

PRD §18: Phase 2 is complete when "**the pilot customer runs a full month without spreadsheets and the attendance lock works**". Its testing plan names attendance edge cases, leave ledger property tests, an accessibility review and mobile usability tests, and §17's release gates add domain verification for any release touching leave or attendance rules. Like spec 42 for Phase 1, this spec adds no features: it proves the criteria with a real pilot month, closes the verification the PRD asks for, and brings the documents in line. Phase 3 does not start until this is green.

**Implements:** PRD §18 Phase 2 completion criteria, risks and testing; §17 release gates, test levels and high-risk areas 2–6; AC-01…AC-04, AC-06, AC-07, AC-08, AC-10 (those in scope); D-8; §13 "Secure development … threat model reviewed per phase"; §14 measurable NFRs and "module boundaries enforced by static checks"; §17 "User acceptance: customer-led scenarios on real policies in a pilot tenant — end of each phase".
**Depends on:** 44 – 75 (73–75 only if built)

## Requirements

### 1. Attendance edge cases (§17 area 5)

- One named suite: shift crossing midnight, daylight-saving and time-zone differences between branches, duplicate device punches, offline sync, geofence boundaries — each case citing the spec that implements it.

### 2. Leave ledger (§17 area 2)

- The property tests (58), accrual idempotency (59) and "year-end rollover matches a simulation" (59) run in CI.

### 3. Authorization matrix (§17 area 3)

- Spec 42's `prd-matrix.fixture.ts` extended with every Phase 2 permission (`attendance:*`, `leave:*`, `shift:manage`, `roster:assign`, `holiday:manage`, `onboarding:*`, `resignation:*`, `announcement:manage`, `policy_hub:manage`, `report:schedule`) and PRD §7's attendance-and-leave column (Payroll Admin locked data only; Team Lead approves only if delegated; only HR overrides a lock), including field rules (punch coordinates, medical certificates) and segregation of duties.

### 4. Tenant isolation (§17 area 4)

- The cross-tenant sweep covers every new route (it reads the route list) and every new job type runs only in its tenant's context.

### 5. Workflow engine (§17 area 6)

- Named tests: delegation chains, escalation timers on working time (63), concurrent decisions on the same leave or regularization, an outcome handler that throws (the decision rolls back and the request stays pending), circular-delegation refusal.

### 6. Cross-cutting acceptance criteria

- Tests named `AC-01`, `AC-02`, `AC-03`, `AC-04`, `AC-06`, `AC-07`, `AC-08`, `AC-10` (attendance side) pass; AC-05 is n/a until Phase 3 payroll, AC-09 until P3 anomaly warnings.

### 7. Domain verification (§17 release gates)

- The evaluator cases (50), accrual, pro-rata and year-end cases (59) and loss-of-pay cases (62) reviewed and **signed off by a domain expert** against the pilot's policies; name and date recorded in `context/phase-2-acceptance.md`.

### 8. Performance (§14, D-8)

- With the pilot's volumes from 44: punch burst of 10 per second sustained, read p95 < 500 ms, write p95 < 1.5 s, dashboards' first content < 2 s, 10,000-row export < 30 s, nightly processing time for the pilot's size. Recorded in `context/perf-baseline.md` (Phase 2 section) with date, commit and data size. A miss gets a logged plan; the gate fails only on not measuring.

### 9. Accessibility and mobile usability (§18 Phase 2 testing)

- Spec 71's axe results and manual review complete; **mobile usability sessions with at least five pilot employees** on their own phones (punch, apply leave, check a request) and two managers (approve from the inbox). Findings fixed or logged with a reason.

### 10. Security

- `context/threat-model-phase2.md`: location data, offline-punch spoofing, the unauthenticated device endpoint (if built), file imports, report links, announcement and policy content, SSO (if built) — each with its mitigation and test. `security-review` run on the Phase 2 diff; no open critical or high finding (§17).

### 11. Module boundaries (§14)

- A lint rule: a module under `apps/api/src/modules/` may not query another module's tables (attendance, leave, approvals, holidays and onboarding talk through exported services). Existing violations fixed or listed with a reason.

### 12. Pilot month (§18 completion criterion)

- One full attendance period in the pilot tenant: punches (web, and devices if built), regularizations, leave, approvals, the lock, and the inputs export (62) used by the pilot's payroll. `context/phase-2-acceptance.md` logs every step still done in a spreadsheet (target: none; each remaining one explained) and the lock evidence. **Customer UAT sign-off** recorded (§17 user acceptance).

### 13. Release hygiene (§17)

- A written, tested rollback plan for each Phase 2 migration; a restore from backup rehearsed within the last quarter.

### 14. Documents reconciled

- `prd-traceability.md`: every Phase 2 ID Done, Partial or Deferred with spec and test file (spec 42's verification script passes). `project-overview.md`, `coding-standards.md` (attendance and leave rules, branch time zones, module boundaries), `CLAUDE.md` project status and `context/features/README.md` updated; paused specs 16–20 marked superseded by 53, 55, 69, 70, 73 and 74.

## Notes

- A failing item is fixed in its own `fix/` branch or logged with a reason; the gate closes only when the PRD criteria are demonstrably met.
- Phase 2's risks are checked here: policy variety (the 44 exceptions list closed), device differences (73–74), geofence accuracy indoors (52's flag rates from the pilot month).

## Testing

1. Changing one Phase 2 grant in a template fails the matrix suite naming role and permission; reverting turns it green
2. The edge-case, property and workflow suites are green in CI
3. The performance script runs twice with comparable numbers; the baseline file holds real measurements
4. The pilot-month log shows the lock done and the inputs used, with no unexplained spreadsheet step; domain and UAT sign-offs recorded
5. The traceability script passes for every Phase 2 row
6. The module-boundary lint rule fails on a planted cross-module query
7. `npm run test`, `test:integration`, `test:e2e`, `lint`, `build` pass; `prisma migrate status` clean
