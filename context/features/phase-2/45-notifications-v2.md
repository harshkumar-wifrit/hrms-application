# Notifications v2 — Digest Mode, Quiet Hours, Template Editor

## Overview

Phase 2 adds a stream of daily attendance and leave notices (missing punch, regularization cap, lock reminders, expiring balances, acknowledgement reminders). Before they arrive, the notification service needs what the PRD already asked for in §6.3 and spec 30 left open (`todos.md`): **digest mode** that groups low-priority notices per day (NTF-003), **quiet hours** for non-urgent items (§6.3 business rule), and an **editor screen** for the per-type templates (NTF-001 `[Config]`, today API-only).

**Implements:** NTF-003, NTF-001 (template editor; completes the Partial row), §6.3 business rule "Quiet hours respected for non-urgent items", §6.3 acceptance ("given an approval pending, when the manager has disabled email, then the in-app item still appears"), NTF-002 (mandatory categories unchanged).
**Depends on:** 30, 44

## Requirements

### Priority per type

- Every type in `lib/notify/notification-types.ts` declares `priority: urgent | normal | low`. Starting set (*confirm with Aditya*):
  - **urgent** — the security category (NT-05, NT-06, MFA and lockout notices) and NT-03 (SLA breached).
  - **normal** — NT-01, NT-02, NT-04, NT-24 and anything a person must act on soon.
  - **low** — informational reminders that block nobody's work: NT-12 (document expiring), and from Phase 2 NT-11 (balance low or expiring), NT-13's 3- and 7-day reminders (not the publish notice), NT-19's overdue reminder.
- A new type cannot be registered without a priority (unit test). Each Phase 2 spec that adds a type states its priority.

### Quiet hours

- Tenant default quiet hours (Settings → Notifications; default 21:00–08:00 tenant time, can be switched off) and a per-user override using the existing `NotificationPreference.quietFrom/quietTo`.
- During quiet hours the **in-app row is written immediately** (it interrupts nobody); the **email** of a `normal` or `low` notice is held: its delivery job's `runAt` moves to the end of the window. `urgent` emails are never held. Mandatory categories still follow quiet hours unless urgent (mandatory means "cannot be switched off", not "must wake you").
- The delivery log shows a held email as `queued` with "held until 08:00".

### Digest mode (NTF-003)

- Per-user switch (default off; the tenant may set the default). When on, `low` emails are not sent one by one: one **daily digest email** at the tenant-set time (default 08:30) lists that day's low-priority notices — title and link each, no salary figures (spec 30's variable whitelist applies to the digest template). No items, no email.
- In-app notices are unchanged. `urgent` and `normal` notices, and the mandatory categories, are never digested.
- A daily job per tenant (a `JobSchedule` row) builds the digests with an idempotency key per user per day, so a rerun sends nothing twice. Each digested delivery row records the digest it went into.

### Template editor (NTF-001 `[Config]`)

- Settings → Notifications → Templates (`settings:manage`): every type with its category, priority, channels and **whitelisted variables**; edit the in-app text and the email subject and body per type, with a live preview rendered from sample values; reset to default. Uses spec 30's existing override API (audited `notification.template.update`). An unknown variable is refused on save, naming it.

### Preferences screen

- The user's preferences gain the quiet-hours override and the digest switch, keyboard operable, with the mandatory categories shown as locked (spec 30).

## Notes

- Quiet hours and digest affect **email only**. NT-07's MSG channel (WhatsApp/SMS) is NTF-004 (P2) and not built.
- All times are in the tenant's time zone; stored instants are UTC.

## Testing

1. **Given an approval pending, when the manager has disabled email, then the in-app item still appears** (§6.3 acceptance, re-run)
2. A `normal` notice at 22:30 with quiet hours 21:00–08:00 → in-app row at 22:30, email at 08:00 tenant time; an `urgent` one (password reset) at 22:30 → email sent at once
3. Digest on: three `low` notices in a day → one digest email at the set time listing three links; zero notices → no email; rerunning the job → no second email
4. Digest on: NT-01 is still emailed immediately; a mandatory-category notice is never digested
5. Template edit: an unknown variable is refused naming it; the preview renders; reset restores the default; an audit row is written
6. The whitelist test still proves no template can carry a pay, bank or statutory variable, digest template included
7. Registering a type without a priority fails the unit test
8. Non-`settings:manage` user → 403 on the editor; another tenant's override id → 404
9. Preferences screen: keyboard, 390px, light/dark, all five states
10. `npm run test`, `test:integration`, `lint`, `build` pass
