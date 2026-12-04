# Announcements with Audience Targeting and Read Tracking

## Overview

HR publishes announcements to the people they concern — the whole company, an entity, a branch, a department or a group — and can see who has read them. Announcements appear on the employee home (66). Polls and surveys are not part of this (ENG-001, P2).

**Implements:** HRO-004, SSP-001 (announcements part), §10 employee home wireframe ("then the latest payslip and announcements").
**Depends on:** 24, 50 (groups), 44

## Requirements

### Model

- `Announcement { title, body, audience { all | entityIds | branchIds | departmentIds | groupIds | designationIds }, publishAt, expiresAt?, pinned, status draft | scheduled | published | archived, createdBy, editedAt? }`. The body is plain text with links and a small, sanitized formatting subset (no HTML, no scripts).
- At publish the audience is resolved into `AnnouncementRecipient` rows — the people who can see it and the denominator for read tracking. A scheduled announcement resolves at `publishAt` (a job). Someone who joins the audience later does not get an old announcement.

### Reading

- `/announcements` for everyone: pinned first, unread marked, expired ones hidden. Opening one records `readAt` once per recipient.
- Someone outside the audience → 404 for that id.

### Managing (`announcement:manage`)

- Create, preview the audience count, schedule, publish, archive, pin. An edit after publishing keeps the reads and shows "edited <time>"; audited (`announcement.*`).
- Read tracking: "read by X of Y" and the unread list (names only), within the manager's own scope; CSV export logged.
- An HR Executive can target only audiences inside their department scope; a wider audience → 400 naming the part outside it.

### Not sent by email or push

- §16 has no announcement notification type, so announcements are in-app (feed and home card) only. An email or push for them needs a §16 catalogue row first — *confirm with Aditya*.

### Permissions (templates + back-fill)

- `announcement:manage` — super_admin, organization_admin, hr_admin (all); hr_executive (department).

## Notes

- Module: `core_hr`.

## Testing

1. Audience "Pune branch" → 30 recipient rows; a Bengaluru employee does not see it and gets 404 by id
2. Opening it records `readAt` once; HR sees "1 of 30" and the 29 unread names
3. Scheduled for tomorrow 09:00 → the job publishes once and resolves recipients then
4. HR Executive targeting another department → 400 naming it
5. Expired → gone from the feed, still in the managers' archive
6. A body containing a script tag is stored and shown without it
7. Edit after publishing → reads kept, "edited" shown, audit row
8. All five states, 390px, keyboard
9. `npm run test`, `test:integration`, `lint`, `build` pass
