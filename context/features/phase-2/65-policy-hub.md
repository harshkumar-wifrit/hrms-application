# Policy Hub and Acknowledgements

## Overview

"Policies live in shared folders with unclear versions, and nobody can prove who read what" (UF-I). The policy hub holds the company's policy documents as versions with effective dates, sends each version to its audience, records who acknowledged which version and when, and lets employees find policies by keyword. Only the current version can be downloaded; older ones stay readable with a banner. The leave and attendance screens link to the policy that explains a rule.

**Implements:** DOC-005, NT-13, UF-I (basic, Phase 2: "version-controlled policies and templates with effective dates, revision history and acknowledgement tracking; search is keyword first"; safeguard "only the current version is downloadable; superseded versions stay viewable with a banner"), NTF-002 (the `policy` category is mandatory), §21 metric "policy acknowledgement completion", §10 design rule 6.
**Depends on:** 36, 64 (audience), 30, 45

## Requirements

### Model

- `PolicyDocument { title, category, summary, linkedPolicyTypes[] }` (e.g. the leave policy document linked to `leave_rules`).
- `PolicyDocumentVersion { versionNo, effectiveFrom, file (spec 36 storage, document type policy_document) | textBody, changeSummary, requiresAck, ackDueDays, audience (64's targeting), publishedBy, publishedAt }`. A published version is never edited; a change is a new version.

### Publishing and acknowledgement

- Publishing resolves the recipients and sends **NT-13** (IN, EM; category `policy`, mandatory; priority `normal`). Reminders at **3 and 7 days** to recipients who have not acknowledged (§16), each once (job with idempotency keys; priority `low`).
- Acknowledge: "I have read and understood <title> v<n>" → `PolicyAcknowledgement { versionId, userId, acknowledgedAt, statementVersion, ip, userAgent }`, unique per version and user (DOC-005: "with version and timestamp").

### Hub (`/policy-hub`)

- The current versions the user is in the audience of, their acknowledgement status, and **keyword search** (Postgres full-text over title, summary and text bodies). An empty result explains what is searched.
- **Only the current version is downloadable.** A superseded version opens read-only with "Superseded on <date> by v<n>" and no download.

### Managing (`policy_hub:manage`)

- Create, publish new versions, choose the audience, see completion per version (acknowledged, pending, percentage; names within scope), export (logged), and "remind now" (at most once a day per version).

### Links from rules

- When a validation or explanation quotes a policy rule (50, 54, 57, 60) and the rule's type is linked to a document, the message links to the current version of that document.

### Permissions (templates + back-fill)

- `policy_hub:manage` — super_admin, hr_admin (all). Reading is by audience membership.

## Notes

- Acknowledgement at onboarding (ONB-004) and AI search (Phase 5) are not built.
- Module: `core_hr`.

## Testing

1. Publish v1 requiring acknowledgement to 50 employees → NT-13 to 50, which no one can switch off; reminders on day 3 and day 7 only to those who have not acknowledged, each once
2. Acknowledging stores version and time; acknowledging twice → one row
3. Publish v2: v1 opens with the banner and has no download (the download route refuses it); v2 needs its own acknowledgement
4. Search "sick" finds the leave policy; a search with no match shows the explained empty state
5. An employee outside the audience → 404 by id
6. The completion report's percentage is right; its export writes an audit row
7. A leave block quoting `leave_rules` links to the current leave policy document
8. All five states, 390px, keyboard
9. `npm run test`, `test:integration`, `lint`, `build` pass
