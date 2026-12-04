# Spec 45 — Notifications v2: progress and evidence

**Status (2026-12-03): implemented and locally verified. Not committed, not merged, not run on Neon, not deployed. Not formally accepted.**

| Level | State |
|---|---|
| Implemented | Yes — this repository, branch `feature/40-self-service-requests` (shared with uncommitted specs 40/41; no new branch was created, per instruction) |
| Locally verified | Yes — unit, integration (embedded Postgres), lint, build, migration drift check, browser walkthrough on an isolated database |
| Formally accepted | **No** — needs Aditya's written record (see "Pending formal evidence") and the spec 42 gate |
| Neon integration run | **Not run** (required before merging a migration — CLAUDE.md) |
| Development database | **Not migrated.** The running dev API hot-reloads this code; non-urgent notification paths fail there until `npm run db:migrate` is applied with authorization |
| Deployed | No |

## Authorization

User-reported: on 3 Dec 2026 the user stated that Aditya confirmed spec 45 may proceed with the prep document's architecture and recommendations. No signed document exists. This is an early start before the spec 42 gate (Phase 1 locally verified, not accepted). Decisions 45-1…45-12 in `decisions-made.md` record what was adopted, including the deviation 45-4 (defaults off).

## Pending formal evidence

- Written confirmation from Aditya of: early start of 45 before G-01 closes (G-04), the priority mapping (G-06 / decision 45-2), Q1–Q5, T-1…T-5 as changed by 45-5 and 45-8, and deviation 45-4.
- Spec 42 gate items (owner sign-offs, GitHub CI, Neon runs) — unchanged by this work.
- Pilot confirmation of the placeholder times (21:00–08:00, 08:30).

## Acceptance criteria (spec 45 "Testing")

| # | Criterion | Evidence | Result |
|---|---|---|---|
| 1 | Manager email off → in-app item still appears | `notifications-v2.int.test.ts` "acceptance: a manager with email off…"; `notify.test.ts` §6.3 case | Pass |
| 2 | `normal` at 22:30 held to 08:00; `urgent` immediate | `quiet-hours.test.ts`, `delivery-plan.test.ts`, `notify.test.ts`; int "test 2" (heldUntil, job, delivery log) | Pass |
| 3 | 3 low → one digest with three links; none → no email; rerun → nothing twice | int "test 3" (incl. two concurrent ticks and a send retry), "zero notices" | Pass |
| 4 | Digest on: NT-01 still immediate; mandatory never digested | int "test 4"; `delivery-plan.test.ts` | Pass |
| 5 | Unknown variable refused naming it; preview; reset; audit row | int "test 5" ×2; `template-service.test.ts`; `notification-format.test.ts`; browser | Pass |
| 6 | Whitelist covers the digest template | `notification-types.test.ts` "test 6" | Pass |
| 7 | Type without a priority fails | `notification-types.test.ts` "test 7" (and it no longer compiles) | Pass |
| 8 | Non-`settings:manage` → 403; another tenant's data → not visible / unchanged | int "test 8" ×2, settings 403/isolation; isolation route manifest; browser (employee 403) | Pass (overrides are addressed by type/channel, not id — prep F3) |
| 9 | Keyboard, 390 px, light/dark, five states | Browser walkthrough (below) | Pass |
| 10 | test, test:integration, lint, build | Below | Pass |

## Run results (2026-12-03)

| Check | Result |
|---|---|
| `npm run test` — API | 100 files, 1,463 passed |
| `npm run test` — web | 15 files, 140 passed |
| v1 baseline (`src/lib/notify src/modules/notifications src/jobs`) | 264/264 before; 323/323 after (264 + 59 new) |
| `npm run test:integration` (embedded Postgres 18) | 35 files, 1,402 passed, 33 todo (pre-existing), 0 failed |
| Spec 45 integration file | 22/22 |
| `npm run lint` (api tsc+eslint, web eslint, shared tsc) | Clean |
| `npm run build` | Pass |
| `prisma validate` | Valid |
| Migration drift (`prisma migrate diff --from-migrations --to-schema --exit-code`, throwaway UTF-8 Postgres) | Empty (exit 0) after fixing one over-long index name |
| `node scripts/verify-traceability.mjs` | OK — 41 Done · 14 Partial · 170 Not started |
| OpenAPI coverage / examples / runtime-response tests | Pass (inside the unit and integration runs) |
| Browser walkthrough (Playwright in scratchpad; web :3200 → API :4200 → throwaway DB; log email) | 25/25 checks |

## Manual test instructions

1. With authorization, apply the migration to the dev DB: `npm run db:migrate` (or `npm run db:local -- reset` for a fresh seeded DB). Restart `npm run dev`.
2. Sign in as `priya@acmetextiles.in` / `Demo@1234` (Super Admin; MFA enforcement as configured locally).
3. Settings → Notifications:
   - "When emails reach you": choose "Use my own quiet hours", 22:00–07:00, digest "On", save → toast; reload → kept.
   - "Company email delivery": switch quiet hours on, set times, save → toast; Settings → Audit log shows `notification_settings.update`.
   - "Notification templates": Edit "Decision made · Email"; type `{{salary}}` → inline error, Save disabled; insert `{{decidedBy}}` with its button; watch the preview; Save → "Customised"; Reset → confirm → default. Press Esc with unsaved text → "Discard your changes?".
4. Sign in as `sanjay@acmetextiles.in` → Settings → Notifications shows only personal settings; `GET /api/settings/notification-settings` answers 403.
5. Digest: with the digest on, raise a document-expiry notice (spec 36 expiry scan) → Delivery log shows "Waiting for the daily digest"; at the company send time the worker sends one digest (log provider prints it redacted).
6. Swagger: `/api/docs` → notifications tag shows `notificationSettings.get/update` and the extended preference/template/delivery schemas.

## Remaining technical issues

- Dev DB and Neon not migrated (see table). `npm run test:integration:neon` must run before merge.
- Next's nav prefetch of the unbuilt `/attendance` routes logs 404s in the browser console (pre-existing, unrelated).
- `NotificationPreference.quietFrom/quietTo` remain unused columns (clean-up later; non-destructive policy).
- A held email keeps its release time if the user later changes their quiet hours (T-5, by design).
