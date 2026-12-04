# Spec 46 — Onboarding checklist, joining form and module tasks: progress

**Status (2026-12-03): implemented and locally verified; NOT committed, NOT accepted.** Branch `feature/40-self-service-requests` (no new branch, per the brief). Decisions 46-1…46-17 in `decisions-made.md`; the ones marked OPEN need the owner.


## Pass of 2026-12-03 (rescheduling, reviewer dialog, join-date integrity) — NOT committed, NOT accepted

Branch unchanged, no commits, no pushes, no deployments, no Neon. **No migration in this pass** (`prisma migrate status` on `hrms_dev`: database schema up to date, 34 migrations). Decisions 46-21 … 46-24 in `decisions-made.md`.

### Done

| Item | What changed | Evidence |
|---|---|---|
| §7 Joining-date rescheduling | `rescheduleJoining` (`modules/onboarding/joining-service.ts`), `POST /api/onboarding/joiners/:employeeId/reschedule` `{ joiningDate, reason }`, shared `joiningRescheduleSchema`, OpenAPI entry, audit registry entry (`joining.reschedule`), NT-19-RESCHEDULED. Same employee, user, login and email; correcting `join` event; `joinedAt`; primary reporting line that started on the old date; open tasks shifted by the same days; reminder and overdue markers cleared; completed tasks untouched. Refused: joined (409), cancelled (409), not after today (400), same date (409), employment history before the new date (409), another tenant (404), no `employee:write` (403). | `onboarding-reschedule.int.test.ts` (4 tests); `onboarding*` integration files 48/48 passed |
| Obsolete-event selection | `joiningDateOf`, the list's `joinDates` and the history-import join check now take the latest **recorded** join, not the latest effective date. | `onboarding-reschedule.int.test.ts` "EARLIER date" test |
| HR control | `canReschedule` on the joiner detail (server-computed, same rule as the API); "Move joining date" button and dialog (date + reason) in Core HR → Onboarding. | Browser walkthrough below |
| Catalogue updates for NT-19-RESCHEDULED | `notification-types.test.ts`, `preference-service.test.ts`, `template-service.test.ts` (24 → 26 templates). | API unit suite |
| OpenAPI | Response sample and `canReschedule` in the schema and sample. | `response-examples.test.ts`, OpenAPI coverage |

### Browser walkthrough (local dev app, synthetic data only)

Script: `scratchpad/walkthrough_reschedule.py` (Playwright, installed Chromium 1254). Signed in as the seeded HR user; created **one synthetic joiner, "Test Joiner Walk 301940" (EMP-0003, `joiner.walk.301940@test.example`), in `hrms_dev`** through the existing API; moved the joining date from 13 Dec 2026 to 23 Dec 2026.

- Move dialog: the button stays disabled until a date and a reason (3+ characters) are entered; the move succeeds, the toast "Joining date moved" appears and the header reads "joins 23 Dec 2026".
- Escape closes the dialog.
- No console errors and no 5xx responses during the run.
- Dark mode and 390 px: no horizontal page overflow (measured). Screenshots were taken but not reviewed visually.

**Cleanup:** that synthetic record remains in `hrms_dev`. HR can cancel it with a reason from the same page (it is pending, so cancelling is allowed), or it can be removed by the owner. It is not a real employee.

### Not done in this pass (with reasons)

- **§3 Bank verification — no default grant changed (46-22).** Super Admin and HR Admin stay without `field:bank:*` (the PRD marks them "g"). `createFieldGrant` exists but no route or screen calls it. Owner decision required: default grant (a PRD deviation, with a backfill migration) or a request/grant screen. Payroll Admin was not used as a workaround.
- **§6 Derived joining-state badges (46-23).** Pre-Joining / Confirmation Pending / Active / Exited are not shown in any HR view. The derivation exists (`joiningStateOf`, `notYetJoined`); the directory change needs a browser check before it is shipped.
- **§4 Document verification "open before verify"** and **§2 View Details for every listed section** were not re-checked in this pass beyond the existing integration tests. Treat as unverified.
- **§5 Dashboard unlock.** The rule is already implemented and covered by the existing integration tests (unconfirmed joiner whose date has come stays restricted; confirming it opens the product; `/api/auth/me` carries `joining` only while restricted). The employee-side browser walk was **not** done.
- **§12 Full 20-step walkthrough** was not done. Only the HR reschedule step was walked in the browser. Employee-side steps (joining form, uploads, dashboard unlock), keyboard-only pass and light-mode checks were not run.

### Gates

| Check | Result |
|---|---|
| `npm run lint` (api `tsc` + eslint, web eslint, shared `tsc`) | clean |
| API typecheck / web typecheck | clean |
| API unit suite (`apps/api`) | 102 files · 1,517 passed |
| Web unit suite (`apps/web`) | 16 files · 159 passed |
| Onboarding integration (`onboarding*`, 4 files) | 48 passed, 0 failed |
| Full integration suite (fresh throwaway DB, `TEST_DB_DIR=.test-db-spec46-pass2b`, port 54349) | 39 files · 1,572 passed · 0 failed · 33 todo. The first full run found 3 failures from this pass (isolation route manifest lacked the reschedule route; notification counts), both fixed and re-run. |

**Test database note:** the default `apps/api/.test-db` cluster was left with a stale postmaster lock by an interrupted run and would not start (the runner says to use a fresh `.test-db-*` folder). Not deleted; the runs above used fresh folders. Those throwaway folders are gitignored and can be removed.


## Verified locally

| Check | Result |
|---|---|
| API unit tests (`apps/api`, all) | 102 files, 1,513 passed |
| Web unit tests (`apps/web`, all) | 16 files, 159 passed |
| Integration, full suite (embedded Postgres 18, throwaway `.test-db`) | First full run: 1,242 passed, 7 failed — all catalogue guards needing spec 46 entries (isolation manifest, RLS table list, scoped-model readers, NT counts, a login sample). After fixing: the 6 affected files re-run, 660 passed, 0 failed (incl. `onboarding.int.test.ts` 19/19 and the cross-tenant isolation sweep over all 23 new routes). The whole suite was not re-run end to end after the fixes. |
| `npm run lint` (api tsc + eslint, web eslint, shared tsc) | clean |
| `npm run build` (api tsc, web `next build`) | passes; `/ess/joining`, `/tasks`, `/core-hr/onboarding`, `/settings/onboarding` built |
| `node scripts/verify-traceability.mjs` | OK — 41 Done · 19 Partial · 165 Not started |

## Not done (blocked or out of scope of this pass)

- **Migration `20261204100000_onboarding_tasks` not applied** to `hrms_dev`, the Neon test branch or production. Needs separate authorisation. Until it is applied to `hrms_dev`, `npm run dev` will fail on the new tables.
- **Browser walkthrough not done** (needs the dev DB migrated): the five UI states, 390 px, keyboard, light/dark (spec 46 testing item 10).
- `test:integration:neon` not run (touches migrations and RLS — required before merge per CLAUDE.md).
- Owner sign-offs: AU-07/ONB-003 (46-8), NT-19 priority (46-9), unconfirmed-joiner rule vs spec 35 (46-2), postponing a joining date (46-3), joiner-entered statutory/dependents (46-5), login disable on cancel (46-14), `joiningFormDays` editor (46-15), and the `onboarding:*` role grants (pinned in `prd-matrix.fixture.ts`).
- Not built (later specs / P2): manual tasks (TSK-001), probation confirm/extend and reminders (ONB-005, NT-18), assets/IT access/policy acknowledgement (ONB-003/004 beyond the bundle), exit tasks (spec 47).

## Spec 46 testing checklist

| # | Item | Where |
|---|---|---|
| 1 | Laptop −3 days (IT pool) and welcome day 0 (manager) → tasks due correctly, NT-19 once each | `onboarding.int.test.ts` "test 1 + 2"; `onboarding.test.ts` due dates |
| 2 | Confirm twice → one bundle | same |
| 3 | Joiner before day one: only the form and own data; bank pending; HR verifies; HR returns education → task reopened, joiner notified | `onboarding.int.test.ts` pre-joining + joining form blocks; `with-tenant.test.ts` pre-joining gate |
| 4 | Cancel with reason → open tasks cancelled in one transaction, audited, exit "did not join" | "test 4" |
| 5 | Overdue job → owners and HR once; rerun → nothing | "test 5" |
| 6 | Role pool: both IT/Asset Managers see it; one completes; leaves both lists | "test 6" |
| 7 | Probation from a 6-month policy; confirmation clears it | day-one block; `onboarding.test.ts` |
| 8 | Template edit publishes a new version; earlier bundle unchanged | "test 8" |
| 9 | Manager without `onboarding:manage` sees only own tasks; other tenant's bundle → 404 | "test 9"; isolation sweep |
| 10 | Five states, 390 px, keyboard | **not done** (browser) |
| 11 | test, test:integration, lint, build | see table above |

## Final verification before the local migration (2026-12-03)

### Gates re-run

| Check | Result |
|---|---|
| Integration, **full suite end to end** (embedded PG 18 on :54329, throwaway) | 37 files · 1,544 passed · 0 failed · 33 todo · no infrastructure crash (only `pg` deprecation warnings) |
| Integration re-run after the cancel fix (onboarding, employee-onboarding, isolation, RLS, tenant-scope, OpenAPI responses, role-template matrix) | 7 files · 770 passed · 0 failed |
| API unit (includes OpenAPI coverage, audit route registry, PRD matrix gate) | 102 files · 1,514 passed |
| Web unit | 16 files · 159 passed |
| `npm run lint` (api `tsc --noEmit` + eslint, web eslint, shared `tsc`) | clean |
| `prisma validate` | valid |
| Build — api `tsc` to a scratch `outDir`; web `next build` (dev server keeps its own `.next/dev`) | both pass; dev servers on :3000/:4000 still answer 200 |
| `prisma migrate status` against `127.0.0.1:54328/hrms_dev` (read-only) | 34 found, only `20261204100000_onboarding_tasks` pending, last in order |

### Fixed in this pass

- **A joined employee's joining could be cancelled.** `cancelJoining` refused only an already-cancelled joining, so a *confirmed* joining whose date had come (a person who has joined) could be "cancelled": exit "did not join", login disabled. Now `hasJoined(status, joiningDate, today)` → 409 "Record an exit instead", and `canCancel` mirrors it. A pending joining past its date (unconfirmed no-show) stays cancellable. Tests: `onboarding.test.ts` (rule), `onboarding.int.test.ts` "a confirmed joiner whose date has come has joined…" (409, no exit event, login untouched, no audit). OpenAPI description updated.

### Found, not changed (need a decision)

1. **Rescheduling (46-3) — the suggested workaround does not fully work.** The `joinedAt` refusal tells HR to cancel and add the person again, but the cancelled joiner keeps their disabled `User`, and `User.email` is unique across all tenants (`User_email_lower_key`), so the new record cannot be invited with the same email. Recommend a follow-up "reschedule joining" (a corrected `join` event while the joining is pending; spec 35 decision) rather than building it inside spec 46; until then the owner must accept the limitation.
2. **Operational eligibility outside the gate.** `EmployeeStatus` is `active | exited`, so pre-joiners and unconfirmed joiners are `active` in the employee list, reports/headcount, manager pickers, approver resolution (spec 37) and onboarding owner resolution (`owners.ts` excludes only disabled users — a task, or an approval step, can land on a pre-joiner who cannot open it). No data leaks *to* the joiner. Attendance/payroll are not built; they must use one shared "operationally joined" predicate (`joiningAccessFor`) rather than `status = active`. Recommended as a guardrail for specs 16–20/48+, and optionally exclude restricted users in `owners.ts` now.
3. **Unverified identity/dependent data is live data (46-5, OPEN).** Bank is held `pending` until verified (safe). PAN/UAN (`writeStatutoryId`) and dependents are written to the record on *save* (even before submit) and can overwrite values HR entered earlier; "submitted/verified" lives only on `JoiningFormItem`. The record views and spec 41 export do not show that state. Nothing consumes them as trusted today (no payroll/statutory filing yet); payroll and statutory specs must check the item's verification, or the owner must decide to hold IDs `pending` like bank.
4. **Migration back-fill 2** opens pending joinings for existing future joiners but not their joiner-owned form tasks or a `joining.open` audit row. On `hrms_dev` it touches 0 employees today (3 tenants, all Asia/Kolkata); it matters only for an environment with future joiners at migration time.
5. Roll-back notes are complete for the schema; they do not remove the `_prisma_migrations` row, and `DELETE FROM "RoleGrant" … onboarding:*` would also remove grants a tenant added to its own custom roles after the migration.

### Browser acceptance checklist (synthetic data only, after `hrms_dev` is migrated)

Use the seeded tenant; create joiners as `Test Joiner N` with `@test.example` emails. Light and dark themes, 1280 px and 390 px, keyboard-only pass for each block.

1. **Pre-joining employee** — add an employee with a joining date +7 days; invite them. As the joiner: sign-in lands on `/ess/joining`; nav shows only the form and notifications; typing `/core-hr/employees`, `/tasks`, `/ess` redirects to the form; the API answers 403 `PRE_JOINING_RESTRICTED`.
2. **Joining form** — fill personal, contact, addresses, education, emergency contacts, dependents ("none" accepted), bank, PAN/UAN; save as draft, then submit each; submitted items lock; form-closes date = joining date + tenant window; invalid PAN/IFSC shows field errors; a duplicate PAN is refused.
3. **Document uploads** — each active mandatory, employee-uploadable type appears; upload, scan pending → clean; a type with expiry asks for it; wrong type refused.
4. **HR verification** — HR Admin (no bank field grant): bank shows no Verify button; API 403. A user with `field:bank:write`: verifies; the account becomes primary/active. Return education with a reason → joiner sees the reason on the form, gets NT-19-RETURNED (no reason text in the notice), task reopens.
5. **Dynamic templates** — Settings → Onboarding: create company-wide and department templates; items with user / role pool / manager / joiner owners, negative and positive due offsets, reminder lead days; preview with a sample date; publish (reason required); edit → new version; archive; a second template for the same target is refused.
6. **Joining confirmation** — confirm before the date: bundle created from the most specific template, tasks with correct due dates, joiner still restricted until the date; confirm twice → one bundle.
7. **Task assignments / role pool** — named user and manager see their tasks in `/tasks`; two holders of the pool role both see a pool task, one completes it, it leaves both lists; a manager without `onboarding:manage` sees only their own tasks.
8. **Joining cancellation** — cancel a pending joiner with a reason (reason required; empty refused): open tasks cancelled, exit "Did not join", login disabled, joiner signed out. A confirmed joiner whose date has come shows no Cancel button.
9. **Probation** — with a `probation_period` policy (e.g. 6 months, company-wide) a confirmed joiner whose date has come gets the end date; HR types a date → kept; a confirmation event clears it; with no policy HR sees the "type the probation end date" action.
10. **Notifications** — NT-19 on assignment, NT-19-DUE reminder, NT-19-OVERDUE to owners + HR (run the task scan), NT-19-RETURNED; each once; dev email goes to the redacted log only (no SMTP).
11. **Responsive / keyboard / theme** — the five UI states (loading, empty, error, populated, restricted) on `/ess/joining`, `/tasks`, `/core-hr/onboarding`, `/settings/onboarding`; no horizontal scroll at 390 px; focus order and visible focus rings; dialogs trap focus and close with Esc; contrast in both themes.

## Final hardening (2026-12-03) — before the local migration

Still NOT committed, NOT accepted, migration NOT applied to `hrms_dev` / Neon. Decisions 46-18 … 46-20.

### Fixed

| # | Issue | Change | Tests |
|---|---|---|---|
| 1 | A pre-joiner (or unconfirmed joiner) is `active`, so an approval step or an onboarding task could land on someone who can open only their joining form. | Shared `notYetJoined` / `hasOperationallyJoined` in `lib/onboarding/joining-access.ts` (the gate's own rule). `routing.ts` `ineligibility` passes them over ("has not joined yet"); `owners.ts` drops them from manager / named user / role pool / HR fallback. | `onboarding-hardening.int.test.ts` "operational eligibility" (4) |
| 2 | The joining form could overwrite a PAN / UAN / passport or a dependents list HR had recorded, before any verification, losing HR's value. | `joining-form-service.ts`: last writer read from the audit trail; anything not written by the joiner is `recordedByHr` (masked, read-only on the form) and a change is 409 with nothing written (a mixed save is refused whole). Joiner may still add missing numbers and correct their own until verified. Shared type + OpenAPI sample + `/ess/joining` editors updated. | "joining form never replaces what HR recorded" (9); `onboarding.int.test.ts` assertion updated |
| 3 | Permission coverage gaps (statutory / dependents verification, cancellation authorisation, department scope). | Tests only — no grant changed. | "permissions" (3): organization_admin 403 on statutory/dependents/bank verify with no audit; HR Executive sees and acts on its department only (others 404); employee 403 and joiner `PRE_JOINING_RESTRICTED` on cancel; empty reason 400 |
| 4 | Migration roll-back comment recommended `DELETE FROM "RoleGrant" … onboarding:*` (would delete tenant-created grants). | Comment replaced by a recovery note; full runbook `context/spec-46-migration-runbook.md` (backup → apply → restore; code roll-back preferred; never delete grants or edit `_prisma_migrations`). | Restore drill below |

### Gates re-run

| Check | Result |
|---|---|
| Integration, full suite, **fresh** test database (`TEST_DB_DIR=.test-db-spec46-hardening`, migration deployed from scratch with the edited comment) | 38 files · 1,561 passed · 0 failed · 33 todo |
| Re-run: onboarding, onboarding-hardening, employee-onboarding (wizard), approvals, approval-delegation, approval-chains, finance-approval-authorization, profile-change, isolation, RLS | 11 files · 609 passed · 0 failed |
| API unit (incl. OpenAPI coverage, audit route registry, PRD matrix gate) / web unit | 1,514 / 159 passed |
| `npm run lint`, web `tsc --noEmit`, api `tsc` (scratch outDir), web `next build`, `prisma validate`, `verify-traceability` | all clean / pass |
| Restore drill (throwaway instance on :54337): cold copy → `DROP TABLE "Task"` → restore copy | before `{migrations:34, Task:true}` · damaged `{Task:false}` · restored `{migrations:34, Task:true}` |

Email stayed on the log-only provider throughout (no SMTP configured for tests).

### Rescheduling a pending joining (46-3) — recommendation, NOT built

Minimum safe design, for approval as a small follow-up spec:

- `POST /api/onboarding/joiners/:employeeId/reschedule` `{ joiningDate, reason }` — `onboarding:manage` + `employee:write` reaching the joiner (same pair as cancel), tenant-scoped through `lockJoining` (404 across tenants / scope). Allowed while the joining is `pending`, or `confirmed` with the date still ahead and `dayOneAppliedAt` null; the new date must be after today (otherwise confirm instead). Refused once joined (`hasJoined`).
- One transaction: append a **correcting `join` event** (spec 35: events are never edited; a correction is a new event with a reason), set `Employee.joinedAt`, move the primary `ReportingLine.effectiveFrom` of the original join to the new date, update the joiner's open `joining_form` task due dates, and for a confirmed bundle recompute open tasks' due dates from the bundle's own template version (`itemDates`) and clear `reminderSentAt` / `overdueNotifiedAt`. Audit `joining.reschedule` (from/to, reason) plus the event's own rows; notify open task owners and the joiner (a new NT type — needs the owner's call on wording/priority).
- Same `Employee` and `User` rows: login and email are untouched, so the duplicate-email problem of cancel-and-re-add never arises.
- **Prerequisite fix:** `joiningDateOf` and `joinDates` pick the join event with the latest *effectiveDate*, so a correction to an EARLIER date would lose. They must pick the latest *recorded* join event (createdAt) — a one-line change, but it touches the gate, so it belongs with this spec and its tests.
- Needs the spec 35 owner's sign-off that a second `join` event is an acceptable correction (alternative: a new `join_correction` event type — a migration).

### Remaining product decisions (owner)

46-2 (unconfirmed joiner restricted on/after day one), 46-3 (rescheduling — above), 46-5 remainder (hold joiner-added identity numbers `pending`, via spec 40's sealed `ProfileChange.proposed` model or similar), 46-8 (AU-07 vs ONB-003), 46-9 (NT-19 priority), 46-14 (login disabled on cancel), 46-15 (`joiningFormDays` editor), the `onboarding:*` default grants; whether a pre-joiner may be picked as a reporting manager (today: allowed, approvals skip them); whether the directory should badge pre-joiners; back-fill 2 does not create form tasks for pre-existing future joiners (0 on `hrms_dev`).
