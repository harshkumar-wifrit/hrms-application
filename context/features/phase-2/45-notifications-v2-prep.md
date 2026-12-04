# Spec 45 — Notifications v2: implementation preparation (not started)

> **Update 2026-12-03:** spec 45 has since been implemented and locally verified on the user-reported confirmation of Aditya (see `context/spec-45-progress.md` and decisions 45-1…45-12). This document is kept as the design record; where the implementation differs (company settings on `Tenant`, no run-marker table, defaults off) the decisions log says why.
>
> **Original status: preparation only. Spec 45 is NOT started, and no application code was changed.**
> Prepared 2026-12-03 while the Phase 1 (spec 42) approval request is with the owner.
> Nothing here is approved: every business rule below marked **Q1–Q5** or **T-n** is a *proposal* awaiting Aditya.

## 0. Why this is a design package and not code

| Rule | Source | Effect |
|---|---|---|
| "Building 45+ starts only when spec 42 is green" | `features/phase-2/README.md` → Before you start; PRD §18 | Spec 42 is locally verified but **not accepted** (`spec-42-progress.md`) |
| G-01 Phase 1 not formally accepted | `phase-2-gaps-and-decisions.md` | Open |
| G-04 May spec 45 start before the pilot intake closes? Recommendation: "allow 45 once G-01/G-02 close and G-06 is signed" | same | Open, owner decision |
| G-06 Which types are urgent / normal / low | same | Open, owner decision (= Q3 below) |
| Spec 44 edits each Phase 2 spec "before it is started" | `44-phase-2-kickoff.md` | Spec 44 is in progress; the findings in §8 are input to it |

No documented, owner-approved exception permits provisional implementation, and none is assumed here. The user's request to keep making progress is an instruction to prepare. It is **not** Aditya's approval and does not override the gate. So this package contains the design, the proposed code, the test design and the dependency map. The pure logic was proved in isolation **outside the repository** (§9). Nothing was merged, migrated or marked accepted.

## 1. What Notifications v1 already gives us (reuse map)

| Need in spec 45 | Already exists (spec 30/31) | Reuse |
|---|---|---|
| Type catalogue, whitelists, no-pay-variable guard | `lib/notify/notification-types.ts` (`define`, `validateNotificationType`, `assertVariablesAreSafe`) | Add one field and sample values; no rewrite |
| Template language, unknown-variable detection | `lib/notify/notification-template.ts`: pure, **no imports** | Move to `packages/shared` for the live preview (re-export from the old path) |
| Template list / save / reset, audited, whitelisted | `GET/PUT/DELETE /api/settings/notification-templates[/:type/:channel]` (`settings:manage`), `template-service.ts`, audit `notification_template.update` / `.reset`, error names the unknown variable | **Used as is** by the editor; the list response gains `category`, `deliveryPriority`, `channels` and `sampleData` |
| Single raise path | `notify(tx, …)`: preferences, visibility, `NotificationDelivery` + `notification.email` job | One branch added at the delivery step (`planEmail`) |
| Email job, idempotent, retries, NT-24 on failure | `modules/notifications/email-job.ts` (`deliverEmail`) | Unchanged for held mail (it just runs later); a digest job reuses `EmailProvider` and the same send/record pattern |
| Delayed run | `enqueue(tx, { runAt })` and `Job.runAt` | Quiet hours = `runAt` at the window end |
| Per-tenant scheduled work | `JobSchedule` rows created in `tenants/service.ts` + migration back-fill (pattern of `documents.expiry-scan`, `approvals.sla-scan`) | One more row type, `notification.digest` |
| Tenant time zone + DST-safe helpers | `Tenant.timezone`, `lib/dates.ts` (`wallClockInTimeZone`, `todayInTimeZone`, `addDaysToIso`) | Quiet-hours maths builds on these |
| Preferences, mandatory lock | `preference-service.ts`, `MANDATORY_NOTIFICATION_REASON`, `effectiveChoice` (mandatory always on), refusal audited | Unchanged; the response gains `quietHours` and `digest` blocks |
| Per-user quiet hour columns | `NotificationPreference.quietFrom/quietTo` (unread) | See T-1: they can't hold a per-user value as the table stands |
| Settings UI | `settings/notifications-tab.tsx` (preferences, locked switches), `delivery-log-tab.tsx`, `settings-page.tsx` tab gating | Extend both; add a Templates section |
| Isolation | `tenantPrisma` / `tenantTransaction` + RLS; override unique `(tenantId, type, channel)` | New tables follow the spec 23 checklist |

Regression baseline taken 2026-12-03: `vitest run src/lib/notify src/modules/notifications src/jobs` → **13 files, 264 tests passed**.

## 2. Pending decisions (open; nothing here is approved)

| # | Question | Proposal (recommendation only) | Alternatives | Blocks |
|---|---|---|---|---|
| **Q1** | Existing `priority: "P0" \| "P1"` vs the new delivery priority | **Keep `priority` as the PRD §16 column** (it is the requirement's build priority: NT-11 and NT-19 are P2 there). Add a **separate** `deliveryPriority: "urgent" \| "normal" \| "low"`. Correct the misleading comment "P0 types ignore quiet hours". | (b) Rename the old field to `prdPriority` and give `priority` to spec 45 (matches the spec's wording, more churn). (c) Derive delivery from P0/P1 (rejected: NT-01 is P0 but spec 45 holds it at night) | Type change, every catalogue entry |
| **Q2** | Do mandatory, non-urgent notices wait for quiet hours? | **Yes** (spec 45: "mandatory means cannot be switched off, not must wake you"). Today it changes nothing: every mandatory type that exists is security, proposed urgent | No: mandatory always immediate | `DeliveryRules.mandatoryFollowsQuietHours` (a parameter, §9) |
| **Q3** | Starting mapping (= G-06) | **urgent**: NT-03, NT-05, NT-06. **normal**: NT-01, NT-02, NT-04, NT-24. **low**: NT-12. Phase 2 types state their own (NT-11 and NT-07 have no email channel, so their rating changes nothing) | Spec 45's starting set is identical; only the sign-off is missing | The catalogue values |
| **Q4** | Digest collection window | **Everything routed to the digest and not yet sent, created before the run** (a missed day carries forward, nothing is lost or sent twice) | Previous tenant calendar day only (items older than one day would need their own rule) | `planDigests` cutoff |
| **Q5** | Digest time inside a user's quiet hours | **The digest is a non-urgent email, so it is held to the end of that user's window** | Digest ignores quiet hours (the company chose the time) | Digest handler |

Technical choices that differ from the spec's wording (also need sign-off, logged here so nothing is resolved silently):

| # | Choice | Why |
|---|---|---|
| T-1 | Per-user quiet hours and the digest switch live in a **new one-row-per-user table `NotificationUserSetting`**. Spec 45 says "using the existing `quietFrom/quietTo`", but `NotificationPreference` has a CHECK that exactly one of type/category is set, so it cannot hold a per-user value. The two columns are left unread (removing them is a later clean-up) | Alternative: relax the CHECK so a `(type null, category null)` row means "user level". It reuses the columns but gives `inApp`/`email` a meaningless row |
| T-2 | The digest `JobSchedule` row fires **every 15 minutes** (`*/15 * * * *`, tenant zone), and the handler decides whether today's digest is due. Spec 45 says "a daily job per tenant" | `hrms_app` has only SELECT on `JobSchedule`, so a digest-time change in Settings could not rewrite a daily cron. A quarter-hourly tick also can't skip a send time lost in a DST gap, and it reads `Tenant.timezone` live, which side-steps G-25 (a zone change leaving schedules on the old zone). The send time is picked in 15-minute steps |
| T-3 | Tenant quiet-hours and digest settings are **ordinary audited tenant settings** (T2–T5 in `phase-2-settings-inventory.md`: "not effective-dated, not versioned"), stored in a new `TenantNotificationSetting` row, not spec 33 policy | The inventory already classifies them this way |
| T-4 | Window maths uses Temporal's "compatible" rule: a window end skipped by spring-forward releases after the gap (02:30 → 03:30). One that happens twice releases at the first | Deterministic, tested (§9) |
| T-5 | A held email's release time is fixed when it is raised. A later change to the user's quiet hours does not move it | Matches "the delivery log shows held until 08:00". Recomputing would need a re-plan job |

## 3. Design

### A. Delivery priority (Q1, Q3)

```ts
// notification-types.ts (proposed)
export const DELIVERY_PRIORITIES = ["urgent", "normal", "low"] as const;      // in @hrms/shared
export type DeliveryPriority = (typeof DELIVERY_PRIORITIES)[number];

export type NotificationTypeDefinition = {
  // …unchanged…
  /** PRD §16 "Priority" column — the requirement's build priority. Not a delivery rule. */
  priority: "P0" | "P1" | "P2";
  /** Spec 45: urgent is never held or digested; low may be digested; normal is held in quiet hours. */
  deliveryPriority: DeliveryPriority;
  /** One sample per whitelisted variable, for the editor's preview. Never real data. */
  sampleData: Readonly<Record<string, string>>;
};
// validateNotificationType gains: deliveryPriority ∈ DELIVERY_PRIORITIES; sampleData keys === variables;
// sampleData values pass assertVariablesAreSafe's word check on their *names* (already true by construction).
```

Because the field is required in the type, the compiler refuses a definition without it. The runtime check covers the spec 45 test 7 ("registering a type without a priority fails").

### B. Quiet hours

- **Tenant** (`TenantNotificationSetting`): `quietHoursEnabled` (default true), `quietFrom` "21:00", `quietTo` "08:00", `digestDefault` (false), `digestSendAt` "08:30". `settings:manage`, audited `notification_settings.update`.
- **User** (`NotificationUserSetting`): `quietMode: company | custom | off`, `quietFrom`, `quietTo`, `digestEnabled Boolean?` (null = company default).
- **Logic** (`lib/notify/quiet-hours.ts`, prototype in §9): `validateQuietWindow`, `effectiveQuietWindow(company, user)`, `quietWindowEnd(instant, window, tz)` (overnight, start-inclusive/end-exclusive, DST-safe), `instantOfWallTime`.
- **In `notify()`**: the `Notification` row is always written at once (in-app is never delayed). Per email recipient, `planEmail()` returns `immediate | held(until) | digest`:
  - `immediate` → as today.
  - `held` → `NotificationDelivery.heldUntil = until` and `enqueue(…, { runAt: until })`.
  - `digest` → `NotificationDelivery.digestPending = true` and **no job**. The digest picks it up.
- **Delivery log**: `NotificationDeliveryItem.heldUntil` → "Queued · held until 08:00" shown in tenant time.

### C. Daily digest (NTF-003)

- `JobSchedule` row `notification.digest`, `*/15 * * * *`, tenant zone. Created in `tenants/service.ts` next to the others and back-filled by the migration (T-2).
- Handler (tenant context, idempotent):
  1. Read `TenantNotificationSetting`. If the local time is before `digestSendAt`, or `NotificationDigestRun(tenantId, localDate)` exists, stop.
  2. Load deliveries with `digestPending = true AND digestId IS NULL AND createdAt < cutoff` (Q4) and run `planDigests`. A user with no items gets no group and no email.
  3. Per user: insert `NotificationDigest(tenantId, userId, localDate)`, unique `(tenantId, userId, localDate)`. A conflict means it already exists, so skip it (rerun safe). Link the deliveries (`digestId`). Enqueue `notification.digest-email` with key `digestJobKey(userId, localDate)` (namespaced per tenant by `enqueue`) and `runAt` from Q5.
  4. Insert the run marker.
- The digest email has its own catalogue entry (`DIGEST`, `category: general`, `deliveryPriority: normal`, variables `itemCount` plus a list of `{title, link}` rendered from the **already-rendered, already-whitelisted** notification titles). The whitelist test covers it (spec 45 test 6).
- Sending reuses `EmailProvider` and the `deliverEmail` record/retry pattern. Linked deliveries become `sent` together.

### D. Template editor: Settings → Notifications → Templates

- **API**: reuse `GET/PUT/DELETE /api/settings/notification-templates…` unchanged in guard and audit. The only change is that `NotificationTemplateItem` gains `category`, `deliveryPriority`, `channels`, `sampleData`.
- **Preview**: move `notification-template.ts` (pure, no imports) to `packages/shared/src/notification-template.ts` and re-export it from the API path. The web then renders the preview **with the same function** the server uses, live on each keystroke, from `sampleData`. Unknown variables are flagged inline (`disallowedVariables`), and the server still refuses them on save with the existing message that names them.
- **UI** (`settings/notification-templates.tsx`, shadcn): a list grouped by category, with a priority badge and channel chips. An editor sheet per type × channel holds subject + body textareas and a variable list (click to insert at the cursor, keyboard operable). The preview panel shows email subject/body plus the "Open in the portal" footer, as `buildEmail` would. "Reset to default" sits behind a confirm dialog, with toasts for save and reset. Visible only with `settings:manage` (the page already receives `canManageCompany`; the API enforces it again).

### E. User preferences

`GET/PATCH /api/notifications/preferences` gain:

```ts
quietHours: { mode: "company" | "custom" | "off"; from: string | null; to: string | null; company: { enabled: boolean; from: string; to: string } };
digest: { enabled: boolean; companyDefault: boolean; sendAt: string };
```

The UI extends `notifications-tab.tsx`. It adds a "Quiet hours" radio group (Company default / My own hours / Off) with two `<input type="time" step="900">` fields, and a "Daily digest" switch whose help text lists which types are low priority. Mandatory categories stay locked with `mandatoryReason` (existing `ChannelSwitch`). The new sections get labelled fieldsets, and errors use `aria-describedby`. The checklist covers 390 px, light/dark and the five states (loading, empty, error, saving, saved).

## 4. Schema proposal (migration not created)

```prisma
model TenantNotificationSetting {           // one row per tenant (T-3)
  tenantId          String   @id
  tenant            Tenant   @relation(fields: [tenantId], references: [id])
  quietHoursEnabled Boolean  @default(true)
  quietFrom         String   @default("21:00")
  quietTo           String   @default("08:00")
  digestDefault     Boolean  @default(false)
  digestSendAt      String   @default("08:30")
  updatedBy         String?
  updatedAt         DateTime @updatedAt
}

model NotificationUserSetting {              // one row per user (T-1)
  id            String   @id @default(cuid())
  tenantId      String
  userId        String
  quietMode     QuietHoursMode @default(company)   // enum company | custom | off
  quietFrom     String?
  quietTo       String?
  digestEnabled Boolean?                          // null = company default
  updatedAt     DateTime @updatedAt
  @@unique([tenantId, userId])
}

model NotificationDigest {
  id        String   @id @default(cuid())
  tenantId  String
  userId    String
  localDate String                                 // YYYY-MM-DD, tenant zone
  itemCount Int
  status    DeliveryStatus @default(queued)
  sentAt    DateTime?
  createdAt DateTime @default(now())
  @@unique([tenantId, userId, localDate])          // per tenant (TI-3)
}

model NotificationDigestRun { tenantId String; localDate String; createdAt DateTime @default(now()); @@id([tenantId, localDate]) }

// NotificationDelivery gains: heldUntil DateTime?, digestPending Boolean @default(false), digestId String? (+ index (tenantId, digestPending, digestId, createdAt))
```

Spec 23 checklist for every new table: `tenantId`, `ENABLE ROW LEVEL SECURITY`, the `tenant_isolation` policy on `app.tenant_id`, grants to `hrms_app` (no DELETE on digest rows), and `hrms_platform` where the scheduler needs them. Back-fill: one `TenantNotificationSetting` per tenant and one `notification.digest` `JobSchedule` per tenant (`WHERE NOT EXISTS`, as in the documents migration). **Run only with `prisma migrate dev` on a feature branch once the gate opens. Not on the dev DB now, not on Neon.**

## 5. Proposed code changes, file by file (once unblocked)

| File | Change |
|---|---|
| `packages/shared/src/notifications.ts` | `DELIVERY_PRIORITIES`, `QUIET_HOURS_MODES`, `quietWindowSchema` (HH:MM, from ≠ to), extended preference and template item types, `updateNotificationSettingsSchema`, preference PATCH `quietHours`/`digest` fields |
| `packages/shared/src/notification-template.ts` | Moved renderer (unchanged code) |
| `apps/api/src/lib/notify/notification-types.ts` | `deliveryPriority`, `sampleData`, validation, Q3 values, fix the P0 comment, digest type |
| `apps/api/src/lib/notify/quiet-hours.ts` + `delivery-plan.ts` | New, from the §9 prototype |
| `apps/api/src/lib/notify/notify.ts` | Load tenant + user settings once per call; `planEmail` per email recipient; set `heldUntil` / `digestPending`; `runAt` |
| `apps/api/src/modules/notifications/digest-job.ts` | New handler (C), registered in `jobs/handlers.ts` with a Zod payload |
| `apps/api/src/modules/notifications/settings-service.ts` | Tenant settings get/update, audited |
| `apps/api/src/modules/notifications/preference-service.ts` | `quietHours` / `digest` read and write (own settings only, from the session) |
| `apps/api/src/modules/notifications/template-service.ts` | Richer list item only |
| `apps/api/src/modules/notifications/delivery-service.ts` | `heldUntil` in items |
| `apps/api/src/modules/notifications/routes.ts` + `openapi.ts` | `GET/PUT /api/settings/notification-settings` (`settings:manage`), `describeRoute` entries; audit-route registry entry (spec 42) |
| `apps/api/src/lib/audit-actions.ts`, `record-registry.ts` | `notification_settings.update`, `notification_user_setting.update`, record types |
| `apps/api/src/modules/tenants/service.ts` | Create the digest schedule and settings row with the tenant |
| `apps/web/src/app/(dashboard)/settings/notifications-tab.tsx` | Quiet hours + digest sections; company settings and Templates sections when `canManageCompany` |
| `apps/web/src/app/(dashboard)/settings/notification-templates.tsx`, `template-editor-sheet.tsx` | New editor |
| `apps/web/src/app/(dashboard)/settings/delivery-log-tab.tsx` | "held until" label |
| `context/prd-traceability.md` | NTF-001 → Done, NTF-003 → Done, in the same commit |

## 6. Test design

**Spec 45 acceptance → planned test**

| Spec test | Level | Planned test |
|---|---|---|
| 1 Manager email off → in-app still appears | int | `notifications-v2.int.test.ts` "NTF §6.3: email off, in-app row exists, no delivery" (re-run of the spec 30 case) |
| 2 22:30 normal → 08:00, urgent immediate | unit + int | `quiet-hours.test.ts`, `delivery-plan.test.ts` (prototyped, §9); int: delivery `heldUntil` and job `runAt` equal 08:00 tenant time; NT-05 job `runAt ≈ now` |
| 3 3 low → 1 digest; 0 → none; rerun → none | unit + int | `planDigests`; int: run the handler twice, one `NotificationDigest`, one job, `EmailProvider` log called once; tenant with zero items → no row, no job |
| 4 NT-01 immediate with digest on; mandatory never digested | unit + int | `planEmail` cases (prototyped) + int |
| 5 Unknown variable refused, preview, reset, audit | unit + int | Existing `template-service.test.ts` cases kept; preview = shared renderer test; int asserts audit rows |
| 6 Whitelist proves no pay/bank variable, digest included | unit | Extend `notification-types.test.ts` to the digest type |
| 7 Type without priority fails | unit | `validateNotificationType` refuses a missing or invalid `deliveryPriority` |
| 8 Non-`settings:manage` → 403; other tenant → 404 | int | 403 on GET/PUT/DELETE templates and on settings. **The routes take `type/channel`, not an override id** (§8 F3), so the test is: tenant B's save/reset never changes tenant A's text, A's list never shows B's override, and B's digest/settings ids answer 404 |
| 9 Preferences: keyboard, 390 px, light/dark, five states | browser | Walkthrough checklist |
| 10 test, test:integration, lint, build | CI | — |

**Also planned**:
- Every new route registered in `audit-route-registry.ts` with an integration assertion.
- OpenAPI coverage test.
- A tenant-isolation case for the digest job (TI-2: tenant A's run never reads or links B's deliveries; key uniqueness per tenant, TI-3).
- Quiet hours on a tenant in `America/New_York` across 8 Mar and 1 Nov.
- Change of user quiet hours does not move an already-held email (T-5).
- v1 regression: the 264 baseline tests unchanged.

The integration DB already parks every `notification.email` job (decision 21), and the provider outside production is the redacted log provider, so **no real email is sent by any test**. The digest job type gets the same parking trigger.

## 7. Dependency map and build order (after the gate)

```
Gate: spec 42 accepted (G-01) ─┐
Owner: G-04 (start 45 early), Q1–Q5, T-1…T-5 ─┼─► spec 44 edits spec 45 (§8) ─► branch feature/45-notifications-v2
                                              │
 1 shared: renderer move, schemas, DeliveryPriority      (no behaviour change; v1 tests must stay 264/264)
 2 catalogue: deliveryPriority + sampleData (Q1, Q3)
 3 template editor UI on existing API                     (independent of 4–6)
 4 migration + settings services + preferences API/UI     (T-1, T-3)
 5 quiet-hours in notify() + delivery log label           (Q2, T-4, T-5)
 6 digest job + schedule back-fill                         (Q4, Q5, T-2)
 7 traceability, OpenAPI, audit registry, full test + browser walkthrough
```

Downstream: specs 46, 53, 56, 59, 60 and 65 each add types with a `deliveryPriority` (Phase 2 README "a priority (spec 45)"), so 45 must merge before the first of them.

## 8. Findings for spec 44 to correct in spec 45 before it starts

- **F1** The name `priority` is already taken by the PRD §16 column (P0/P1/P2). See Q1.
- **F2** NT-11 and NT-07 have **no email channel** (PRD §16: IN; IN, MSG). Rating them `low` does nothing for quiet hours or the digest. The spec's list implies otherwise.
- **F3** Test 8 "another tenant's override id → 404": overrides are addressed by `type/channel`, never by id. Rewrite as in §6.
- **F4** "Using the existing `quietFrom/quietTo`" is not possible without changing the `NotificationPreference` CHECK. See T-1.
- **F5** "A daily job per tenant": the send time is configurable and `hrms_app` cannot write `JobSchedule`. See T-2.
- **F6** The code comment on `priority` ("P0 types ignore quiet hours") contradicts spec 45, where NT-01…04 are P0 but normal. Fix it with Q1.

## 9. Prototype (outside the repository) and results

Proved in the session scratchpad, importing the repository's real `apps/api/src/lib/dates.ts` read-only, with Node 24's test runner. **23/23 passed.**

- `quiet-hours.ts`: `minutesOf`, `validateQuietWindow`, `effectiveQuietWindow`, `instantOfWallTime` (compatible DST rule), `quietWindowEnd`.
- `delivery-plan.ts`: `planEmail(input, rules)` with Q2 as `DeliveryRules.mandatoryFollowsQuietHours`; `planDigests(pending, cutoff)` (Q4 as the cutoff); `digestJobKey`; `digestDue`.
- Cases covered:
  - Spec tests 2 and 4.
  - Window boundaries, same-day and overnight windows.
  - Two tenants in different zones at one instant.
  - New York spring forward (8 Mar 2026) and fall back (1 Nov 2026), including a notice in the repeated hour.
  - A window end inside the gap (02:30 → 03:30 EDT) and a twice-occurring end.
  - London spring forward.
  - Malformed and equal times refused.
  - Override precedence.
  - Digest: three items → one group, none → no group, cutoff, separate users, stable key, due-once.

The prototype code is the starting point for step 5–6 in §7. Copy it in with Vitest instead of `node:test` once the branch exists.

## Appendix — prototype source (verbatim, kept here because the scratchpad is temporary)

In the repository the `dates.ts` import becomes `../dates.js`.

### quiet-hours.ts

```ts
// PROPOSED for spec 45 — apps/api/src/lib/notify/quiet-hours.ts (not in the repository; prototype only).
// Pure functions: when a non-urgent email falls inside a quiet window, the instant the window ends in the
// tenant's time zone. Reuses lib/dates.ts (wallClockInTimeZone, todayInTimeZone, addDaysToIso).
import { addDaysToIso, wallClockInTimeZone } from "file:///C:/Users/hkhar/OFFICE/hrms-application/apps/api/src/lib/dates.ts";

/** "HH:MM" on a 24-hour clock, tenant-local. */
export type QuietWindow = { from: string; to: string };

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Minutes after local midnight, or throws for anything that is not "HH:MM". */
export const minutesOf = (value: string): number => {
  const match = HHMM.exec(value);
  if (!match) throw new Error(`'${value}' is not a time like 21:00`);
  return Number(match[1]) * 60 + Number(match[2]);
};

/** A window must name two different times; it may cross midnight (21:00–08:00). */
export const validateQuietWindow = (window: QuietWindow): string | null => {
  try {
    if (minutesOf(window.from) === minutesOf(window.to)) return "Start and end must be different times";
  } catch (err) {
    return (err as Error).message;
  }
  return null;
};

/** User override beats the company default; "off" means no quiet hours for this user. */
export type CompanyQuietHours = { enabled: boolean } & QuietWindow;
export type UserQuietHours = { mode: "company" } | { mode: "off" } | ({ mode: "custom" } & QuietWindow);

export const effectiveQuietWindow = (company: CompanyQuietHours, user: UserQuietHours | null): QuietWindow | null => {
  if (user?.mode === "off") return null;
  if (user?.mode === "custom") return { from: user.from, to: user.to };
  return company.enabled ? { from: company.from, to: company.to } : null;
};

const MS_PER_MINUTE = 60_000;

/**
 * The instant a wall-clock time on a date happens in `timeZone`, with Temporal's "compatible" rule:
 * a time skipped by a spring-forward change resolves to the same distance after the gap (02:30 → 03:30);
 * a time that happens twice in a fall-back change resolves to the earlier one.
 */
export const instantOfWallTime = (isoDate: string, minuteOfDay: number, timeZone: string): Date => {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const target = Date.UTC(y, m - 1, d, Math.floor(minuteOfDay / 60), minuteOfDay % 60);
  const offsetAt = (instant: number): number => {
    const c = wallClockInTimeZone(new Date(instant), timeZone);
    return Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute) - Math.floor(instant / MS_PER_MINUTE) * MS_PER_MINUTE;
  };
  // The offsets in force a day either side bracket any change on this date.
  const before = offsetAt(target - 24 * 60 * MS_PER_MINUTE);
  const after = offsetAt(target + 24 * 60 * MS_PER_MINUTE);
  const candidates = [...new Set([before, after])]
    .map((offset) => target - offset)
    .filter((instant) => offsetAt(instant) === target - instant)
    .sort((a, b) => a - b);
  if (candidates.length > 0) return new Date(candidates[0]!); // exists (twice → earlier)
  // Skipped: read it with the offset from before the change, which lands after the gap.
  return new Date(target - before);
};

const isoOf = (c: { year: number; month: number; day: number }): string =>
  `${String(c.year).padStart(4, "0")}-${String(c.month).padStart(2, "0")}-${String(c.day).padStart(2, "0")}`;

/**
 * If `instant` is inside the quiet window (start inclusive, end exclusive) on the tenant's wall clock, the
 * instant the window ends; otherwise null. Overnight windows (from > to) end on the next local day when the
 * instant is in the evening part.
 */
export const quietWindowEnd = (instant: Date, window: QuietWindow, timeZone: string): Date | null => {
  const from = minutesOf(window.from);
  const to = minutesOf(window.to);
  if (from === to) return null;
  const clock = wallClockInTimeZone(instant, timeZone);
  const now = clock.hour * 60 + clock.minute;
  const today = isoOf(clock);

  if (from < to) return now >= from && now < to ? instantOfWallTime(today, to, timeZone) : null;
  if (now >= from) return instantOfWallTime(addDaysToIso(today, 1), to, timeZone);
  if (now < to) return instantOfWallTime(today, to, timeZone);
  return null;
};
```

### delivery-plan.ts

```ts
// PROPOSED for spec 45 — apps/api/src/lib/notify/delivery-plan.ts (prototype only, not in the repository).
// The one decision `notify()` would make per recipient per email: send now, hold until the quiet window ends,
// or put it in the daily digest. Every rule that awaits an owner decision is a parameter (`DeliveryRules`),
// so nothing unapproved is hardcoded.
import { quietWindowEnd, type QuietWindow } from "./quiet-hours.ts";

export type DeliveryPriority = "urgent" | "normal" | "low";

/** Q2 (pending): do mandatory, non-urgent notices wait for quiet hours? Spec 45 proposes yes. */
export type DeliveryRules = { mandatoryFollowsQuietHours: boolean };

export type EmailPlan = { mode: "immediate" } | { mode: "held"; until: Date } | { mode: "digest" };

export type PlanInput = {
  priority: DeliveryPriority;
  mandatory: boolean;
  digestEnabled: boolean;
  quietWindow: QuietWindow | null;
  timeZone: string;
  now: Date;
};

export const planEmail = (input: PlanInput, rules: DeliveryRules): EmailPlan => {
  if (input.priority === "urgent") return { mode: "immediate" };
  if (input.priority === "low" && input.digestEnabled && !input.mandatory) return { mode: "digest" };
  if (input.quietWindow && (!input.mandatory || rules.mandatoryFollowsQuietHours)) {
    const until = quietWindowEnd(input.now, input.quietWindow, input.timeZone);
    if (until) return { mode: "held", until };
  }
  return { mode: "immediate" };
};

// ── Digest (NTF-003) ───────────────────────────────────────────────────────────────────────────

export type PendingDigestItem = { deliveryId: string; userId: string; createdAt: Date };

/** Unique per tenant once `enqueue()` namespaces it: one digest per user per tenant-local day. */
export const digestJobKey = (userId: string, localDate: string): string => `notification-digest:${userId}:${localDate}`;

/**
 * Groups pending low-priority deliveries per user, taking only those created before `cutoff` (Q4 pending: the
 * proposal is "everything not yet digested, up to the run", so a missed day is carried, never lost). A user with
 * nothing pending gets no group, so no empty email is possible.
 */
export const planDigests = (pending: readonly PendingDigestItem[], cutoff: Date): Map<string, string[]> => {
  const groups = new Map<string, string[]>();
  for (const item of [...pending].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    if (item.createdAt >= cutoff) continue;
    const list = groups.get(item.userId) ?? [];
    list.push(item.deliveryId);
    groups.set(item.userId, list);
  }
  return groups;
};

/** Is the tenant's digest due on this tick? `sendAt` is "HH:MM" tenant-local; a tick at or after it, once per day. */
export const digestDue = (localMinuteNow: number, sendAtMinute: number, alreadyRanToday: boolean): boolean =>
  !alreadyRanToday && localMinuteNow >= sendAtMinute;
```

### spec45.test.ts (node:test; becomes Vitest)

```ts
// Prototype tests for spec 45's pure logic. In the repository these become quiet-hours.test.ts and
// delivery-plan.test.ts (Vitest); here node:test, so nothing in the repository is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { effectiveQuietWindow, instantOfWallTime, quietWindowEnd, validateQuietWindow } from "./quiet-hours.ts";
import { digestDue, digestJobKey, planDigests, planEmail, type PlanInput } from "./delivery-plan.ts";

const NIGHT = { from: "21:00", to: "08:00" };
const iso = (d: Date | null) => d?.toISOString() ?? null;
const IST = "Asia/Kolkata";
const NY = "America/New_York";
const LDN = "Europe/London";

test("spec 45 test 2: 22:30 IST inside 21:00–08:00 → held until 08:00 IST next day", () => {
  assert.equal(iso(quietWindowEnd(new Date("2026-12-03T17:00:00Z"), NIGHT, IST)), "2026-12-04T02:30:00.000Z");
});

test("early-morning part of an overnight window ends the same local day", () => {
  assert.equal(iso(quietWindowEnd(new Date("2026-12-04T02:29:00Z"), NIGHT, IST)), "2026-12-04T02:30:00.000Z"); // 07:59 IST
});

test("boundaries: start inclusive, end exclusive", () => {
  assert.notEqual(quietWindowEnd(new Date("2026-12-03T15:30:00Z"), NIGHT, IST), null); // 21:00 IST
  assert.equal(quietWindowEnd(new Date("2026-12-03T15:29:00Z"), NIGHT, IST), null); // 20:59 IST
  assert.equal(quietWindowEnd(new Date("2026-12-04T02:30:00Z"), NIGHT, IST), null); // 08:00 IST
});

test("same-day window (13:00–14:00)", () => {
  const w = { from: "13:00", to: "14:00" };
  assert.equal(iso(quietWindowEnd(new Date("2026-12-03T08:00:00Z"), w, IST)), "2026-12-03T08:30:00.000Z"); // 13:30 → 14:00
  assert.equal(quietWindowEnd(new Date("2026-12-03T08:30:00Z"), w, IST), null);
});

test("tenants in different zones: the same instant is quiet in one and not the other", () => {
  const instant = new Date("2026-12-03T17:00:00Z"); // 22:30 IST, 12:00 EST
  assert.notEqual(quietWindowEnd(instant, NIGHT, IST), null);
  assert.equal(quietWindowEnd(instant, NIGHT, NY), null);
});

test("DST spring forward (New York, 8 Mar 2026): window ends 08:00 EDT, not 08:00 EST", () => {
  // Sat 7 Mar 22:30 EST = 03:30Z on 8 Mar; clocks go 02:00 → 03:00 that night.
  assert.equal(iso(quietWindowEnd(new Date("2026-03-08T03:30:00Z"), NIGHT, NY)), "2026-03-08T12:00:00.000Z");
});

test("DST fall back (New York, 1 Nov 2026): window ends 08:00 EST", () => {
  // Sat 31 Oct 22:30 EDT = 02:30Z on 1 Nov; clocks go 02:00 → 01:00 that night.
  assert.equal(iso(quietWindowEnd(new Date("2026-11-01T02:30:00Z"), NIGHT, NY)), "2026-11-01T13:00:00.000Z");
});

test("a notice raised during the repeated hour is still held", () => {
  // 01:15 EST (the second 01:15) = 06:15Z
  assert.equal(iso(quietWindowEnd(new Date("2026-11-01T06:15:00Z"), NIGHT, NY)), "2026-11-01T13:00:00.000Z");
});

test("a window end skipped by spring forward releases after the gap (02:30 → 03:30 EDT)", () => {
  assert.equal(iso(instantOfWallTime("2026-03-08", 150, NY)), "2026-03-08T07:30:00.000Z");
  assert.equal(iso(quietWindowEnd(new Date("2026-03-08T04:00:00Z"), { from: "22:00", to: "02:30" }, NY)), "2026-03-08T07:30:00.000Z");
});

test("a window end that happens twice (fall back) releases at the first one", () => {
  assert.equal(iso(instantOfWallTime("2026-11-01", 90, NY)), "2026-11-01T05:30:00.000Z"); // 01:30 EDT
});

test("DST spring forward (London, 29 Mar 2026): 08:00 BST", () => {
  assert.equal(iso(quietWindowEnd(new Date("2026-03-28T23:00:00Z"), NIGHT, LDN)), "2026-03-29T07:00:00.000Z");
});

test("validation: equal times and malformed times are refused", () => {
  assert.equal(validateQuietWindow(NIGHT), null);
  assert.match(validateQuietWindow({ from: "08:00", to: "08:00" })!, /different/);
  assert.match(validateQuietWindow({ from: "8:00", to: "09:00" })!, /not a time/);
  assert.match(validateQuietWindow({ from: "24:00", to: "09:00" })!, /not a time/);
});

test("user override beats company default; 'off' clears; company off + no override → none", () => {
  const company = { enabled: true, ...NIGHT };
  assert.deepEqual(effectiveQuietWindow(company, null), NIGHT);
  assert.deepEqual(effectiveQuietWindow(company, { mode: "company" }), NIGHT);
  assert.deepEqual(effectiveQuietWindow(company, { mode: "custom", from: "23:00", to: "06:00" }), { from: "23:00", to: "06:00" });
  assert.equal(effectiveQuietWindow(company, { mode: "off" }), null);
  assert.equal(effectiveQuietWindow({ ...company, enabled: false }, null), null);
  assert.deepEqual(effectiveQuietWindow({ ...company, enabled: false }, { mode: "custom", from: "22:00", to: "07:00" }), { from: "22:00", to: "07:00" });
});

const base: PlanInput = { priority: "normal", mandatory: false, digestEnabled: false, quietWindow: NIGHT, timeZone: IST, now: new Date("2026-12-03T17:00:00Z") };
const rules = { mandatoryFollowsQuietHours: true };

test("planEmail: urgent is never held (spec 45 test 2, password reset)", () => {
  assert.deepEqual(planEmail({ ...base, priority: "urgent", mandatory: true }, rules), { mode: "immediate" });
});

test("planEmail: normal at 22:30 is held until 08:00", () => {
  assert.deepEqual(planEmail(base, rules), { mode: "held", until: new Date("2026-12-04T02:30:00Z") });
});

test("planEmail: outside the window, or with no window, it is sent now", () => {
  assert.deepEqual(planEmail({ ...base, now: new Date("2026-12-03T06:30:00Z") }, rules), { mode: "immediate" });
  assert.deepEqual(planEmail({ ...base, quietWindow: null }, rules), { mode: "immediate" });
});

test("planEmail: low + digest on → digest; low + digest off → held", () => {
  assert.deepEqual(planEmail({ ...base, priority: "low", digestEnabled: true }, rules), { mode: "digest" });
  assert.equal(planEmail({ ...base, priority: "low" }, rules).mode, "held");
});

test("planEmail: spec 45 test 4 — normal and mandatory are never digested", () => {
  assert.notEqual(planEmail({ ...base, digestEnabled: true }, rules).mode, "digest");
  assert.notEqual(planEmail({ ...base, priority: "low", mandatory: true, digestEnabled: true }, rules).mode, "digest");
});

test("planEmail: Q2 is a parameter — mandatory non-urgent held only when the rule says so", () => {
  assert.equal(planEmail({ ...base, mandatory: true }, { mandatoryFollowsQuietHours: true }).mode, "held");
  assert.equal(planEmail({ ...base, mandatory: true }, { mandatoryFollowsQuietHours: false }).mode, "immediate");
});

test("digest: three low notices → one group of three; none → no group (no empty email)", () => {
  const cutoff = new Date("2026-12-04T03:00:00Z");
  const items = ["a", "b", "c"].map((id, i) => ({ deliveryId: id, userId: "u1", createdAt: new Date(Date.UTC(2026, 11, 3, 5 + i)) }));
  assert.deepEqual([...planDigests(items, cutoff)], [["u1", ["a", "b", "c"]]]);
  assert.equal(planDigests([], cutoff).size, 0);
});

test("digest: items after the cutoff wait for the next run; users are kept apart", () => {
  const cutoff = new Date("2026-12-04T03:00:00Z");
  const groups = planDigests(
    [
      { deliveryId: "late", userId: "u1", createdAt: new Date("2026-12-04T03:00:00Z") },
      { deliveryId: "x", userId: "u2", createdAt: new Date("2026-12-03T10:00:00Z") },
    ],
    cutoff,
  );
  assert.deepEqual([...groups], [["u2", ["x"]]]);
});

test("digest: the job key is stable per user per local day, so a rerun enqueues nothing new", () => {
  assert.equal(digestJobKey("u1", "2026-12-04"), digestJobKey("u1", "2026-12-04"));
  assert.notEqual(digestJobKey("u1", "2026-12-04"), digestJobKey("u1", "2026-12-05"));
  assert.notEqual(digestJobKey("u1", "2026-12-04"), digestJobKey("u2", "2026-12-04"));
});

test("digest: due once the local time passes the send time, once a day (a 15-minute tick cannot skip it)", () => {
  assert.equal(digestDue(8 * 60 + 29, 8 * 60 + 30, false), false);
  assert.equal(digestDue(8 * 60 + 30, 8 * 60 + 30, false), true);
  assert.equal(digestDue(8 * 60 + 44, 8 * 60 + 30, false), true);
  assert.equal(digestDue(9 * 60, 8 * 60 + 30, true), false);
});
```
