# Feature Specs

Build order for **Increment 1**. One spec = one branch = one commit.

Each spec is small enough to implement, test and merge in a single sitting. They are ordered by dependency — do not reorder without checking the "Depends on" line.

## Workflow per spec

1. Copy the spec's content into `context/current-feature.md`
2. Create branch: `feature/<name>`
3. Implement
4. Test: browser walkthrough + `npm run test` + `npm run build`
5. Commit (**ask first**), merge to `main`, delete branch
6. Mark completed in `current-feature.md` and add a line to History

## Order

| # | Spec | Area | Depends on |
|---|---|---|---|
| 01 | `01-project-setup.md` | Foundation | — |
| 02 | `02-database-schema.md` | Foundation | 01 |
| 03 | `03-design-system.md` | Foundation | 01 |
| 04 | `04-auth-backend.md` | Auth | 02 |
| 05 | `05-tenant-middleware-rbac.md` | Auth | 04 |
| 06 | `06-audit-logging.md` | Infra | 05 |
| 07 | `07-auth-ui.md` | Auth | 03, 04 |
| 08 | `08-app-shell.md` | Shell | 05, 07 |
| 09 | `09-platform-tenants-list.md` | Platform | 08 |
| 10 | `10-platform-tenant-detail.md` | Platform | 09, 06 |
| 11 | `11-core-hr-org.md` | Core HR | 08 |
| 12 | `12-core-hr-employees.md` | Core HR | 11 |
| 13 | `13-core-hr-employee-detail.md` | Core HR | 12 |
| 14 | `14-tenant-settings.md` | Core HR | 12 |
| 15 | `15-platform-devices.md` | Attendance | 10 |
| 16 | `16-iclock-receiver.md` | Attendance | 15 |
| 17 | `17-device-user-mapping.md` | Attendance | 16, 12 |
| 18 | `18-attendance-processing.md` | Attendance | 17 |
| 19 | `19-attendance-register.md` | Attendance | 18 |
| 20 | `20-dashboard.md` | Shell | 19 |

## PRD Phase 1 — Foundation (specs 21–42)

The PRD (`../prd/hrms-prd.md`) now governs. Phase 1 is its P0 foundation; the Phase 1 gate (PRD §18) is spec 42. **Specs 16–20 (biometric receiver → dashboard) are paused** (decision PRD-1) and are revisited at PRD Phase 2 (ATT-011). Each spec lists the PRD IDs it implements and its Given/When/Then criteria; keep `../prd-traceability.md` in step.

| # | Spec | Implements (PRD) | Depends on |
|---|---|---|---|
| 21 | `21-rename-platform-admin.md` ✅ | decision PRD-2 | — |
| 22 | `22-integration-test-harness.md` | AC-01 (harness), §13/§17 isolation tests | 21 |
| 23 | `23-rls-tenant-isolation.md` | D-3, §13 | 22 |
| 24 | `24-org-structure.md` | PLT-001, HRO-001 | 23 |
| 25 | `25-role-model.md` | PLT-004, MGR-003, §7 rules 3, 8 | 24 |
| 26 | `26-role-admin-ui.md` | §7 rules 2, 5, 6, 7 | 25 |
| 26a | `26a-web-permission-gating.md` | PLT-004 (UI side), MGR-003 | 25, 26 |
| 27 | `27-field-protection-encryption.md` | PLT-005, §7 rule 1, §13 | 25 |
| 28 | `28-audit-v2.md` | PLT-006, AC-02 | 25, 27 |
| 29 | `29-background-jobs.md` | AU-14, §14 queue | 23, 28 |
| 30 | `30-notifications-v1.md` | NTF-001/002/005, NT-01…06, NT-24 | 29 |
| 31 | `31-auth-hardening.md` | PLT-002, PLT-003, PLT-008, NT-05 | 30 |
| 32 | `32-mfa-totp.md` | PLT-002 (MFA) | 31, 27 |
| 33 | `33-policy-versioning.md` | PLT-007, HRO-002, AC-03 | 24 |
| 34 | `34-employee-record-v2.md` | EMP-001/003/005/006 | 24, 27, 33 |
| 35 | `35-employment-history.md` | EMP-002, EMP-007 | 33, 34, 29 |
| 36 | `36-document-store.md` | DOC-001/002/004, NT-12, AU-05 | 34, 30, 29 |
| 37 | `37-approval-engine-core.md` | APR-001/002/005/006 | 25, 30, 33, 35 |
| 38 | `38-approval-delegation-sla.md` | APR-003/004, AU-04, NT-02/03, AC-04 | 37, 29 |
| 39 | `39-approval-chain-config.md` | HRO-003 (basic) | 38 |
| 40 | `40-self-service-requests.md` | EMP-004, SSP-002, MGR-001, APR-007 | 39, 34 |
| 41 | `41-bulk-import-export.md` | PLT-009, AC-08 | 34, 35, 29 |
| 42 | `42-phase-1-gate.md` | PRD §18 Phase 1 completion | 22 – 41 |
| 43 | `43-openapi-docs.md` | PRD §14 "API style" (OpenAPI), §17 Contract tests | 22, 25 |

Suggested build order is the numeric order; 33 can move earlier, and 36 can run in parallel with 37–38 once 30 is done. **Decisions still needing the PRD author's sign-off** are marked "confirm with Aditya" inside the specs (25: tenant_admin → Super Admin mapping; 26: removing a role that still has users; 31: breach-check failure mode; 30: email provider; 35: dotted-line visibility; 40: the sensitive-field default list) plus the open PRD questions Q-3 pricing, Q-8 India residency and D-2 pilot customer.

Spec 43 (OpenAPI description + Swagger UI) is outside the Phase 1 gate: it has no requirement ID and nothing in 22–42 depends on it. It can be built any time after 25; the sooner it lands, the fewer routes it has to describe. It also logs one open PRD conflict for Aditya (unversioned `/api/*` vs. §12 "Versioned REST under a path version").

**PRD Phase 2 (attendance, leave, self-service) has its specs in [`phase-2/`](phase-2/README.md): specs 44–76, with their own order, PRD coverage and sign-off list.** They were written ahead of the Phase 1 gate: spec 44 corrects them against the pilot customer's real policy documents (D-2) before anything is built, and building starts only when spec 42 is green. They replace paused specs 16–20.

PRD Phases 3–6 (payroll, recruitment …) get their specs when the previous gate passes; Phase 3 needs D-4/D-6 decided.

## Not in Phase 1

Attendance and leave, payroll and statutory, expenses, recruitment, performance, assets, service desk, reports library, workflow studio, assistant (PRD Phases 2–6). Biometric devices (ATT-011) are P2 and paused with specs 16–20.

See `../prd/hrms-prd.md` §18 for the roadmap and `../decisions-made.md` for decisions already taken.
