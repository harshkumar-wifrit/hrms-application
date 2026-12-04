# Notifications v1 — In-App Inbox, Email, Preferences, Delivery Log

## Overview

"Timely, non-noisy alerts so nobody has to check the system to find work" (PRD §6.3). This spec builds the service and the in-app inbox plus email; approvals, security events and integrations plug into it. WhatsApp/SMS (NTF-004, P2) and digest mode (NTF-003, P1, Phase 2 with attendance noise) are out of scope.

**Implements:** NTF-001, NTF-002, NTF-005; notification types NT-01 … NT-06 and NT-24 (defined here; NT-01–04 are *fired* by spec 37/38, NT-05 by spec 31, NT-06 by spec 26/32); principle "no salary figures in email".
**Depends on:** 29

## Requirements

### Schema (migration `notifications`)

- `Notification { id, tenantId, userId, type, category security|approval|payroll|policy|general, title, body, link?, data Json?, readAt?, createdAt }` indexed `(tenantId, userId, readAt, createdAt)`.
- `NotificationPreference { userId, type?, category?, inApp, email }`; mandatory categories (`security`, `payroll`, `policy`) cannot be switched off (NTF-002) — the API refuses, the UI shows them locked with the reason.
- `NotificationDelivery { id, notificationId, channel, status queued|sent|failed|dead, attempts, lastError?, providerMessageId?, sentAt? }` — the delivery log (NTF-005).
- `NotificationTemplateOverride { tenantId, type, channel, subject, body }`: defaults live in code (`notification-types.ts`: type, owner, default channels, template, "do not send when" rule); a tenant may override subject/body (NTF-001 `[Config]`). Rendering is Mustache-style with a **whitelist of variables** per type.
- All tables: RLS + scoping extension.

### Service

- `notify(tx, { tenantId, type, recipients, data, link })` — called **inside the caller's transaction** (like `writeAudit`); writes the in-app rows immediately and enqueues email delivery jobs (spec 29). In-app is always written, whatever the email preference ("given an approval pending, when the manager has disabled email, the in-app item still appears").
- **No salary figures, ever:** templates may only reference whitelisted variables; a test fails if any template references a variable from a protected field group (spec 27). Email bodies carry a link to the secure portal instead.
- Recipient resolution respects scope (a recipient must be allowed to see the linked object).
- Quiet hours: the data model has a place (`NotificationPreference.quietFrom/To`) but delivery-time suppression for non-urgent email is a documented follow-up; mandatory and P0 types ignore it regardless.

### Email provider

- `EmailProvider` interface with `LogEmailProvider` (dev/test; writes to the log with redaction) and `SmtpEmailProvider` (nodemailer; `SMTP_URL` from env/secret store). **Decision to confirm:** vendor-neutral SMTP vs a transactional API (Resend/SES). The adapter makes it a one-file change. Credentials never shown in the UI.
- Delivery job: send → record provider id → on failure retry with backoff (spec 29) → after the last retry mark `failed`, **the in-app notice remains**, and **NT-24** raises an admin alert ("Integration or import failure"). Failures are visible to tenant admins in the delivery log.

### API / UI

- `GET /api/notifications?unread=&cursor=` (own only, paginated), `GET /unread-count`, `POST /:id/read`, `POST /read-all`; `GET/PATCH /api/notifications/preferences`.
- Topbar bell with unread badge and a popover of the latest items; `/notifications` page with filters and mark-all-read; Settings → Notifications for preferences; Settings → Delivery log (`settings:manage`) with status filter and retry of a failed delivery.
- All five states; mobile-first (employees live on phones).

## Notes

- The seed list in `notification-types.ts` is the source for the PRD §16 table; types for later modules are added by their specs, not pre-created.
- Notification rows are not audited (high volume, not a sensitive record); delivery failures and preference changes to mandatory categories are.

## Testing

1. `notify` inside a rolled-back transaction → no notification, no job
2. Email disabled for a type → in-app row still appears, no email job
3. Disabling a mandatory category → 400; non-mandatory → saved
4. Template referencing a protected variable → test fails; rendered email for a payroll-type test contains a link and no amount
5. Provider failing five times → delivery `failed`, in-app item still there, NT-24 raised to admins; retry from the log works
6. A user reads only their own notifications; another tenant's/other user's id → 404
7. Unread count updates after mark-read / read-all
8. Tenant override of a template renders; an override using a non-whitelisted variable is rejected
9. Bell and inbox work at 390px, light/dark, all five states
10. `npm run test`, `test:integration`, `lint`, `build` pass
