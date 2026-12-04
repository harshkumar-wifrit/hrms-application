# Spec 40 self-service field policy (working default)

Status: conservative implementation pending product-owner confirmation.

## Enabled in this increment

- **Phone:** may be changed directly by the linked employee account. The API only accepts the caller's own record, applies the existing phone duplicate warning/acknowledgement rule, and writes an audit row in the same transaction.
- **Bank account, legal name, statutory identifier, address:** submitted as `profile_change` approval requests. The current employee record stays in effect until the approval engine's final approval handler updates it. Bank and statutory values are encrypted in the request row and never included in the approval engine payload. Request details mask those values and hide legal-name/address details from viewers who lack the relevant read scope.
- **Salary, bank edits through any direct route, identity data, and legal employment fields:** no self-service direct-write path is added.
- **Other employee fields:** unavailable for self-service for now. This avoids guessing on date of birth, gender, nationality, personal email, dependents, education and emergency contacts while their privacy/read/write policy is unconfirmed.

## Unresolved product decisions

1. Confirm the spec's proposed default that phone, address, emergency contacts, education and personal email may be changed immediately. This implementation treats address as approval-gated (it is personal data and appears in the PRD's self-service journey) and does not expose the other fields.
2. Confirm whether address belongs in the `profile_change` approval type or should use direct update after approval of the field classification.
3. DEC-3 is approved as HR Admin only (24 Nov, `context/decisions-made.md` Spec 39 decision 39-1). Routing was checked and gives no Super Admin fallback.

No requirement was removed. Deferred field capabilities remain in Spec 40 and the priority backlog.
