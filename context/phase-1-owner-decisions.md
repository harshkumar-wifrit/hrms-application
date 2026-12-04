# Phase 1 — decisions awaiting the owner

Prepared 2026-12-01 for the Spec 42 gate. Nothing below has been approved. Each row states what the code does today, so the owner can accept it, change it, or make it a blocker. The engineering recommendation is the first option in each row.

**Status at the 2026-12-01 technical closure.** Nothing is approved. Engineering has verified each "current implementation" cell against the code (file references given inline). Only decision 2 changed in code: refresh-token reuse now writes `auth.refresh_reuse`, so the owner is asked to *confirm* that fix, not to accept a gap. Agreement with the current role templates is not authorization approval — the grants in section 3 stay as they are until the owner decides.

## Current state (final pass, 2026-12-01, original repository) — read this first

Sections 1–5 below are the analysis as prepared **before** D1 and D3a were implemented and FIN-2 was fixed; they are kept as the record of the options. What the code does now, and the exact sign-off still needed (nothing has been signed):

| ID | Decision | Implemented behaviour (verified in code and tests) | Sign-off required from the owner | Blocks acceptance? |
|---|---|---|---|---|
| D1 | Import staging retention | `uploaded`/`validated`/`failed` staging erased 30 days after `ImportBatch.stateChangedAt`; a committed batch's skipped rows erased 7 days after `committedAt`; active states never purged; daily `core-hr.import.staging-purge` at 00:20 tenant time; one `employee.import.staging_purge` audit row per batch (`import-retention.ts`; `import-retention.test.ts`, `import-retention.int.test.ts`). Failed batches that failed before the migration start their 30 days at migration. | Approve the 30-day and 7-day periods **and** the migration-time clock for pre-existing failed batches — or name other periods (one constant each in `import-retention.ts`). | **Yes** |
| D2 | Refresh-token reuse audit | `auth.refresh_reuse` (reason `rotated_token_reused` / `concurrent_use` / `session_ended`, session id only, never a token or hash) written in the same committed transaction that revokes the family, before the 401 (`service.refresh-reuse.test.ts`, `sessions.int.test.ts`). | Confirm the fix (or accept the gap in writing). | **Yes**, until confirmed |
| D2b | Six remaining audit exemptions | Logout, MFA setup, policy preview, notifications read-all / read-one, approval-chain preview — each persists nothing sensitive (`audit-route-registry.ts`). | Accept the six exemptions. | No |
| D3a | Auditor personal data | `employee:read-personal` is `masked` for the Auditor template; the personal section is returned redacted, education and emergency contacts omitted; existing tenants' **system** Auditor role migrated by `20261203110000_auditor_personal_masked` (`employee-personal-mask.test.ts`, `masked-reach.test.ts`, `auditor-personal-migration.int.test.ts`). | Approve masked as the Auditor's personal-data level. | **Yes** |
| A-1 | Custom roles cloned from the Auditor | **Unchanged on purpose**: a tenant's own clone keeps `employee:read-personal: all`. Query to list them is in `phase-1-security-exceptions.md`. | Decide per tenant: keep, or have the tenant administrator change it (the platform does not rewrite administrator-created roles). | **Yes** (a decision, not a code change) |
| D3b / FIN-2 | Finance Executive approval reach | `approval:act: all` kept as the authority to decide steps routed to Finance by a chain; it is **no longer a read grant** — an unassigned request is a 404 (`canSeeRequest`; `finance-approval-authorization.int.test.ts`). | Confirm this visibility rule. | **Yes** |
| D4 | Neon as integration evidence | CI uses embedded Postgres 18; Neon run not done. | Accept one recorded `npm run test:integration:neon` run as the evidence (and authorise running it). | No (but CLAUDE.md requires the Neon run before merging migrations / tenant-scope changes) |
| D5 | Young dependency versions | Production audit 0 vulnerabilities; 7 moderate dev-only (`minimatch` via `typescript-eslint`). | Sign off the patched versions (42-8) and the dev-only exception with a review date. | No |
| — | `deploy.yml` (documentation-only workflow) | Present; manual trigger only, deploys nothing, reads no secret (Spec 42 §4). | Confirm it may be committed. | No |

Legend — **Blocks acceptance?** yes = Phase 1 cannot be marked accepted until decided; no = can be accepted with the risk recorded.

## Approval checklist (3 December 2026) — one line per sign-off

Prepared by engineering; **nothing below is approved**. "Owner" = Aditya (PRD author, signs product and security decisions). "Repo owner" = whoever holds GitHub admin and the Neon credentials. Tick a box only with a written answer (name, date, chosen option) recorded here.

| # | Exact question | Engineering recommendation | Options | Consequences | Responsible | Status |
|---|---|---|---|---|---|---|
| 1 | **Import data retention (D1).** Do you approve erasing encrypted import staging 30 days after a batch's last state change (uploaded / validated / failed), skipped rows of a committed batch 7 days after commit, and starting the 30 days at migration time for batches that failed before the migration? | Approve as built. | (a) Approve; (b) other periods — one constant each in `import-retention.ts`; (c) keep indefinitely (not recommended). | (a) Personal data in staging has a fixed life; users lose the error CSV after the period. (b) One-line change plus test update. (c) Unbounded retention of PAN/contact data. | Owner | ☐ Not approved |
| 2 | **Refresh-token reuse audit (D2).** Do you confirm that reusing a spent or ended refresh token must write `auth.refresh_reuse` (reason + session id, never the token) in the same transaction that revokes the session family? | Confirm. | (a) Confirm; (b) accept no audit row in writing. | (a) Token theft attempts are traceable. (b) A known gap in the §13 audit trail. | Owner | ☐ Not approved |
| 3 | **Auditor sensitive-field visibility (D3a + A-1).** Do you approve `masked` as the Auditor's level for the personal profile and every protected field group (salary, bank, statutory, medical, disciplinary), lifted only by an audited `FieldGrant`? And for custom roles a tenant cloned from Auditor before the change (still `all`): keep, or ask each tenant administrator to change them? | Approve masked; ask tenant administrators to review their clones (the platform does not rewrite administrator-made roles). | (a) Masked + tenant review; (b) masked + platform rewrites clones (needs a migration and consent); (c) return to `all`. | (a) Least privilege; Auditor sees that values exist, not what they are. (c) Auditor reads every DOB, address and emergency contact. | Owner | ☐ Not approved |
| 4 | **Auditor document copies (new, D6).** Today the Auditor template has **no `document:view`**, so an Auditor can neither open nor download (copy) any employee document; sensitive types would need the field group in full anyway (decision 9). Should the Auditor be able to view and download **non-sensitive** documents of every employee? | Keep none for Phase 1; grant per audit engagement with a time-boxed custom role if needed. | (a) Keep none (current); (b) grant `document:view: all` to the template (non-sensitive only; each view audited, `document.view`); (c) view-only without download (not built — needs a spec). | (a) Matches "masked unless granted": a file has no masked form. (b) Auditor can take copies of every certificate and letter; matrix fixture and `prd-matrix-gate` change. (c) Engineering work. | Owner | ☐ Not decided |
| 5 | **Finance employee-data visibility (D3b / FIN-2).** Do you confirm that the Finance Executive (PRD Profile "–") sees employee data only on approval requests whose step is routed to them (assignment or delegation), never through `approval:act: all` alone (an unassigned request answers 404)? | Confirm. | (a) Confirm; (b) remove `approval:act` from the template and name finance approvers in chains; (c) widen to see all requests (not recommended). | (a) Current tested behaviour. (b) Narrower still; chains must name people. (c) Finance reads every request's employee data. | Owner | ☐ Not approved |
| 6 | **Permission to commit the current work.** May the uncommitted Spec 40, 41, 42 and 43 work on `feature/40-self-service-requests` (incl. `.github/`, 7 migrations, the 42-19 import fix and 42-20/21 test and CI fixes) be committed on a branch, pushed, and a PR opened so CI can run? | Yes, after the owner's review of the diff; split per spec if preferred. | (a) Commit as one branch; (b) split into per-spec commits/branches; (c) hold. | Nothing in rows 7–9 or the CI criteria can be verified until this happens. | Owner (decision); Engineering (does it) | ☐ Not approved |
| 7 | **Performance acceptance.** Read p95 at 100 simultaneous sessions is 675–1,035 ms for **one** API process (target 500 ms); measured cause: the Node event loop is saturated; **2 processes gave 401 ms, 4 gave 309 ms** (`perf-baseline.md` § Bottleneck diagnosis). Do you accept (a) "run ≥ 2 API instances in production" as the remedy, re-measured on the production stack before Phase 3 go-live, or (b) the miss with the plan, or (c) require a code optimisation before acceptance? | (a). | (a) Deployment remedy; (b) accept miss + plan (Spec 42 fails Phase 1 only on not measuring); (c) code work in the tenant gate path (own spec + Neon run). | (a) Hosting cost of a second instance. (c) Delays Phase 1; touches tenant isolation code. | Owner | ☐ Not decided |
| 8a | **Audit exemptions (D2b).** Accept the six exempt mutation routes (logout, MFA setup, policy preview, notifications read / read-all, chain preview)? | Accept. | Accept / require audit on any of them. | Low risk; each persists nothing sensitive. | Owner | ☐ |
| 8b | **Neon run (D4).** Authorise one `npm run test:integration:neon` run on the dedicated test branch as the integration evidence, and the backup/restore rehearsal (checklist in `spec-42-progress.md`)? | Authorise. | Authorise / Neon in CI (needs secrets in CI). | CLAUDE.md requires the Neon run before merging these migrations. | Owner; Repo owner runs it | ☐ |
| 8c | **Young dependency versions (D5).** Sign off the patched production versions (42-8) and the 7 dev-only moderate findings with a review date? | Sign off; review 2027-01-15. | Sign off / wait for versions to age. | Production audit is 0 vulnerabilities either way. | Owner | ☐ |
| 8d | **Secret-scan allowlist.** Approve adding `.gitleaksignore` with exactly the 8 fingerprints of the intentional test fixtures (prepared, not applied)? Without it the CI secret scan fails on this branch. | Approve. | Approve / rewrite the fixtures so no rule matches. | Narrow, per-finding; nothing else is ignored. | Owner | ☐ |
| 8e | **Branch protection on `main`.** Apply the settings listed in `spec-42-progress.md` (3 December report)? | Apply. | — | Without it CI is advisory. | Repo owner | ☐ |
| 8f | **`deploy.yml`** (documentation only, deploys nothing) may be committed? | Yes. | Yes / no. | None. | Owner | ☐ |
| 8g | **Implementation decisions** 42-1 … 42-24 and the Spec 40/41 decision tables in `decisions-made.md`. | Sign off. | Sign off / reopen named items. | — | Owner | ☐ |
| 8h | **Threat model** review (`threat-model-phase1.md`). | Review. | — | Not a spec requirement; recommended. | Owner | ☐ |

## 1. Retention of encrypted staging for abandoned or failed imports

| | |
|---|---|
| **Current implementation** | Staged rows (encrypted with AES-GCM, tenant-bound) are erased on successful commit and on cancellation. A batch that is `failed`, or left at `uploaded`/`validated` and never touched, keeps its encrypted rows indefinitely. Skipped source rows of a committed batch also stay encrypted so the error CSV can be downloaded. No purge job exists. |
| **Risk** | Personal data (name, contact, PAN when supplied) is retained with no defined period, which conflicts with data minimisation. The rows are encrypted, so exposure needs the key as well as database access. |
| **Recommended option** | Fix a finite period for abandoned (never committed) and failed batches — e.g. 30 days after last change — and add a purge job (`import.staging-purge`) that erases `encryptedData`, keeps the batch row with its counts, and writes an audit row per batch. |
| **Alternatives** | 7 days (tighter, the uploader may lose a failed batch before reading it); 90 days (more time to correct files, longer exposure); keep indefinite (not recommended). |
| **Operational impact** | A scheduled job and one audit action. Users lose the error CSV of a failed batch after the period; the page shows "expired" instead. |
| **Verified 2026-12-01** | `apps/api/src/modules/core-hr/import-service.ts` (comments near lines 657 and 809) states the erasure rules and that retention is an open owner decision. No `import.staging-purge` job or retention constant exists in the codebase. |
| **Blocks acceptance?** | **Yes.** No duration has been invented in code (decision 42-11). |

## 2. The audit exemptions (six, after the refresh-reuse fix)

Every mutation route is classified in `apps/api/src/test-support/audit-route-registry.ts`. Originally seven were `EXPLICITLY_EXEMPT`; `POST /api/auth/refresh` is now `AUDITED`:

| Route | Reason recorded | Risk | Recommendation |
|---|---|---|---|
| `POST /api/auth/refresh` | **Now audited (2026-12-01).** Reuse of a spent or ended refresh token writes `auth.refresh_reuse` (`reason`: `rotated_token_reused`, `concurrent_use` or `session_ended`; `session` = session id; never a token or hash) in the same committed transaction that revokes the family, before the 401. Verified by `integration/sessions.int.test.ts` (4 tests) and `modules/auth/service.refresh-reuse.test.ts` (5 tests). | Previously reuse left no trace. | **Owner to confirm** the fix. If the owner prefers to keep it exempt, that acceptance must be written here, and the audit-route registry must say so. |
| `POST /api/auth/logout` | Ends the caller's own session. | Low. | Accept the exemption. |
| `POST /api/auth/mfa/setup` | Generates an unconfirmed secret; the factor is active only at `/mfa/confirm`, which audits `mfa.enable`. | Low. | Accept. |
| `POST /api/settings/policies/:type/preview` | Calculates a draft; persists nothing. | Low. | Accept. |
| `POST /api/notifications/read-all` | Marks the caller's own inbox read. | Low. | Accept. |
| `POST /api/notifications/:id/read` | Same, one notice. | Low. | Accept. |
| `POST /api/approvals/chains/:type/preview` | Resolves approvers for a draft; persists nothing. | Low. | Accept. |

**Blocks acceptance?** The refresh-reuse row: implemented; it blocks only until the owner confirms it (or accepts the gap in writing). The other six: no.

## 3. Twenty-two permission grants not mapped to a PRD §7 cell

These are the `PRD_PHASE1_PINNED` keys in `apps/api/src/test-support/fixtures/prd-matrix.fixture.ts`. The gate proves the templates match the pins; it does **not** prove the pins match the PRD. The assessment below is an independent least-privilege reading, not a PRD reading.

| Permission | Shipped holders (scope) | Least-privilege assessment | Concern |
|---|---|---|---|
| `employee:read-personal` | super_admin, org_admin, hr_admin (all); hr_executive (department); employee (self); **auditor (all)** | **Verified:** `role-templates.ts` auditor template grants `employee:read-personal: "all"`, while the same template masks every protected salary, bank, statutory, medical and disciplinary field (`field:*:read: "masked"`). So an auditor reads the full personal profile (DOB, addresses, education, emergency contacts) of every employee. Auditor reading every employee's personal profile is broader than an audit role usually needs. | **Review.** Least-privilege option: change the auditor grant to `masked` (the RBAC `masked` scope exists) or `department`, so personal fields are masked unless the owner lifts them. Confirm the read path honours `masked` for this permission before choosing it. |
| `org:manage` | super_admin, org_admin, hr_admin (all) | Reasonable. | — |
| `attendance:correct` | super_admin, org_admin, hr_admin (all); hr_executive (department) | Reasonable (corrections need a reason and are audited). | — |
| `attendance:check-in` | self for every employee-backed role | Self-service; reasonable. | — |
| `leave:apply` | self for every employee-backed role | Self-service; reasonable. | — |
| `leave:policy` | super_admin, hr_admin (all) | Reasonable. | — |
| `device:map-users` | super_admin, hr_admin (all) | Reasonable. | — |
| `settings:manage` | super_admin (all) only | Narrow; org_admin is not granted it. | Confirm with PRD whether org_admin should configure settings. |
| `document:upload` | super_admin, org_admin, hr_admin (all); hr_executive (department); employee (self) | Reasonable. | — |
| `document:manage` | super_admin, hr_admin (all) | Reasonable. | — |
| `approval:act` | super_admin, hr_admin, **finance_executive (all)**, department_head (department), manager (team) | **Verified:** `role-templates.ts` finance_executive template grants `approval:act: "all"`. The engine still checks the step's assignee (spec 37), so this is reach to the inbox and decisions, not authority over steps they are not assigned to. | **Review.** Least-privilege option: remove `approval:act` from the finance_executive template and let approval chains name finance approvers explicitly (the engine already enforces the assignee). Alternative if the owner wants the role-wide reach: keep it and record it as an intended grant. |
| `policy:configure` | super_admin, hr_admin (all) | Reasonable. | — |
| `field:salary:write` | payroll_admin (all) | Reasonable (Phase 2 owner). | — |
| `field:bank:write` | payroll_admin (all) | Reasonable. | — |
| `field:statutory_id:write` | hr_admin (all) | Reasonable. | — |
| `field:medical:write` | hr_admin (all) | Medical data written by HR admin; confirm intent. | Confirm. |
| `field:disciplinary:read` | auditor (masked) | Masked read for an auditor; reasonable. | — |
| `field:disciplinary:write` | none | No holder. Least privilege, but no one can record a disciplinary field. | Decide who may record (PRD §13 SoD). |
| `payroll:prepare` | payroll_admin (all) | Reasonable. | — |
| `payroll:approve` | none | No holder; Phase 2 decides. | Phase 2. |
| `bank_change:create` | none | No holder. Bank-change requests have no initiator yet. | Phase 2 / decide. |
| `bank_change:approve` | none | No holder. | Phase 2 / decide. |

**Blocks acceptance?** The `employee:read-personal` (auditor) and `approval:act` (finance executive) rows should be decided before acceptance; the rest no.

## 4. Embedded PostgreSQL versus Neon for CI integration tests

| | |
|---|---|
| **Current implementation** | CI runs the integration suite against the embedded Postgres 18 that the runner starts itself (no secrets in CI; decision 42-5). `npm run test:integration:neon` against the dedicated Neon test branch is documented as the pre-merge check for migrations, row-level security, transaction handling and the pooler. It has not been run for this candidate. |
| **Risk** | Embedded Postgres differs from Neon in pooler behaviour, TLS, connection latency and version details. A pooler-specific fault (e.g. the P2028 cold-pool issue noted in `prisma.ts`) would not appear in CI. |
| **Recommended option** | Keep embedded Postgres for every PR; require one green Neon run recorded in the progress tracker before Phase 1 acceptance, and before merging any migration. Add it to a nightly schedule later. |
| **Alternatives** | Run the Neon branch in CI (needs secrets in CI and a cost/isolation review); run only manually. |
| **Operational impact** | One Neon run now (the branch and its credentials are owner-held). |
| **Blocks acceptance?** | **No**, if the owner accepts the single recorded Neon run as the evidence. Yes if the owner wants Neon in CI. |

## 5. Recently patched dependency versions

| | |
|---|---|
| **Current implementation** | Production dependencies: `npm audit --omit=dev` reports 0 vulnerabilities. Fixes applied at the smallest patched versions (decision 42-8): `cross-spawn` 7.1.2, `fast-uri` 3.1.9, `ip-address` 10.7.7, `vite` 8.4.0, `vitest` 5.0.3, `concurrently` 9.2.5 (brings `shell-quote` 1.12.0). Three of these (`cross-spawn`, `ip-address`, `vite`) are days old; no older patched release exists. Full tree (dev) still shows 7 moderate findings in `typescript-eslint` / `minimatch`. |
| **Risk** | Supply-chain: very new releases have had little time for others to find problems. Dev-only findings do not ship, but they are in the build toolchain. |
| **Recommended option** | Accept the production fixes after the owner reviews the `cross-spawn` source diff (already reviewed by engineering: escaping only). Track the dev-only moderate findings as a known exception with a review date. |
| **Alternatives** | Wait for the versions to age (for example two weeks) before merging. This delays the critical fix, so it is not recommended for a critical finding. |
| **Operational impact** | Re-run `npm audit` on each dependency change; the dev findings need a planned `typescript-eslint` upgrade. |
| **Blocks acceptance?** | **No** for production (0 findings). The owner should sign off the young versions (42-8) before acceptance. |

## Summary for the owner

| # | Decision | Blocks Phase 1 acceptance? |
|---|---|---|
| 1 | Retention period for failed/abandoned encrypted staging | **Yes** |
| 2 | Refresh-token reuse audit (implemented 2026-12-01) | **Yes** until the owner confirms the fix (or accepts the gap in writing) |
| 2 | Other six audit exemptions | No |
| 3 | `employee:read-personal` for auditor; `approval:act` for finance executive | **Yes** (decide before acceptance) |
| 3 | Other 20 pinned grants | No |
| 4 | Neon run as the CI evidence | No (if the single run is accepted) |
| 5 | Young dependency versions | No (production 0 findings); owner sign-off requested |
