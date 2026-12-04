# Spec 40 acceptance checklist

Status: **Partial**. Automated checks pass; browser acceptance is outstanding.

| Requirement | Acceptance criterion | Implementation | Test evidence | Browser | Remaining blocker |
|---|---|---|---|---|---|
| EMP-004 | Employee can submit profile change; sensitive data stays pending until approved; rejection/withdrawal do not change active data | Implemented for phone and approval-gated bank/name/statutory/address; other fields disabled pending policy | `profile-change.int.test.ts` 5/5: pending/approval/rejection, masking/encryption, notifications, send-back/resubmit, withdrawal | Not run | Live request-to-decision walkthrough |
| SSP-002 | My Requests shows state/current approver/age/escalation; request history and details available | Implemented in `/requests` | API integration suite and unit suite passed | Not run | Browser rendering and navigation review |
| MGR-001 | Waiting on Me inbox, authorized actions, required reject comment, send-back | Implemented in `/requests`; approval engine routes decisions | Integration suite passed; route permission tests included | Not run | Exercise each action with seeded employee/approver sessions |
| APR-007 | Bulk approve only explicitly registered low-risk request types | Implemented; no production request type registered low-risk; bank/statutory excluded | Integration test covers allowed low-risk test type and disallowed types | Not run | Confirm UI affordance in browser |
| NT-01 / NT-04 | Notify approver and employee on applicable request events | Implemented through approval notification path | ProfileChange integration verifies notification creation | Not run | Verify visible notification outcomes |
| PRD §6.5 | Existing bank account remains active until HR approval; approval swaps atomically | Implemented | Isolated PostgreSQL integration tests cover pending/approved/rejected | Not run | Browser workflow |
| PRD §6.17 | Unauthorized/other-tenant requests are inaccessible; protected data masked | Implemented via tenant scoped service and field masking | Isolation suite and ProfileChange tests pass | Not run | Browser permission-specific view |
| PRD §10 | Persistent Requests navigation and pending count; ESS waiting card | Implemented | Web unit tests and build pass | Not run | Browser badge/navigation and 390px review |
| UF-O | Profile correction request path | Deferred per P0/P1 matrix | No implementation claim | Not run | Deferred requirement; retain backlog |
| UX / accessibility | Desktop, 390px, keyboard, loading/empty/error states | UI implemented; not visually accepted | Build and lint pass | Not run | Browser host unavailable in this session |

## Verification evidence

- Full isolated PostgreSQL suite: 24 files, 1,065 tests passed; 31 existing TODO tests.
- Focused ProfileChange integration file after final assertions: 5/5 passed.
- Unit tests: API 83 files / 1,303 tests; web 13 files / 131 tests.
- Lint, Prisma validation and full production build passed.
- ProfileChange migration applied to a fresh isolated embedded PostgreSQL database. No existing development or production database was migrated.
- DEC-3 remains HR Admin only; routing has no Super Admin fallback.

## Remaining business decisions

1. Confirm whether phone, address, emergency contacts, education and personal email may be saved immediately, as proposed by Spec 40; current implementation exposes only direct phone editing.
2. Confirm whether address remains approval-gated or can be directly updated after field classification.
3. Confirm write/read rules for date of birth, gender, nationality, dependents and education; these remain unavailable.

These policy decisions do not change the approved HR Admin-only fallback.
