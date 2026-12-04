# Production release 1: scope (proposed)

Target: December 23, 2026, for internal company use first. External customers only after a separate go decision.

Status: PROPOSED. The scope is only what passes every release gate on December 23. Anything else stays in the backlog.

## In scope (Phase 1 foundation, internal use)

| Area | Requirement IDs | Current status (23 Nov) | Needed to reach release |
|---|---|---|---|
| Login, password, MFA | PLT-002, §13-SEC-1 | COMPLETE (code) | Verify in staging with real MFA apps |
| Sessions and idle timeout | PLT-003, §13-SEC-2 | COMPLETE (code) | Staging check |
| Roles, scopes, 13 templates | PLT-004, RULE-3, RULE-5, RULE-6, RULE-8 | COMPLETE (code) | Cell-level check against PRD section 7 (spec 42) |
| Field protection | PLT-005 | PARTIAL | Salary remains absent (no data model); explicit in release notes |
| Audit log | PLT-006, §13-SEC-8 | COMPLETE (code) | Retention policy decided (D-6) |
| Policy versioning | PLT-007, HRO-002 | PARTIAL | Works for config; closed-period lock applies only to modules in release |
| Account recovery | PLT-008, NT-05 | PARTIAL | Confirm HR notification |
| Organisation setup | PLT-001, HRO-001 | PARTIAL | Decision on employee assignment (Proposal 2) |
| Employee records, history, directory | EMP-001, EMP-002, EMP-003, EMP-005, EMP-007 | COMPLETE (code) | Directory paging (W1-7) |
| Duplicate detection | EMP-006 | PARTIAL | Phone and identity check at create |
| Self-service profile edit through approval | EMP-004, SSP-001, SSP-002 | MISSING | Spec 40 (Sprint 2) |
| Approvals | APR-001 to APR-006, MGR-001, UF-H, AC-04 | PARTIAL | Spec 39 (Sprint 2); decision on fallback (Proposal 3); inbox UI |
| Manager scope | MGR-003 | COMPLETE (code) | Staging check |
| Notifications | NTF-002, NTF-005, NT-01 to NT-06, NT-12, NT-24 | PARTIAL | Triggers wired for release flows; SMTP configured (B-03) |
| Documents | DOC-001, DOC-002, DOC-004 | PARTIAL | Production scanner (B-01); S3 bucket (B-04); checklist UI |
| Scheduled jobs | AU04, AU05, AU14, AU-12 (dry run), AU-16 (verification), RULE-7 | PARTIAL / COMPLETE | Retention and access-review handlers (W1-6) |
| Bulk import (only if done) | PLT-009, AC-08 | MISSING | Sprint 2 or 3; otherwise moved to release 2 |
| Admin console | §10-NAV-2, admin pages | COMPLETE (code) | Security review |

## Explicitly out of release 1 (stays in backlog)

- Phase 2: attendance (ATT-*), leave (LVE-*), regularisation, manager team view (MGR-002), live dashboard (ATT-012), reports beyond audit export (RPT-*), biometric (ATT-011, paused by PRD-1).
- Phase 3: payroll (PAY-*), statutory (STA-*), expenses and loans (EXP-*), letters (DOC-003), acknowledgements (DOC-005), payslips (UFM).
- Phase 4: recruitment (REC-*), onboarding and exit (ONB-*), assets (AST-*), performance (PRF-*), tasks (TSK-*), service desk (SVC-*), HR cases (HRO-006), announcements (HRO-004), probation (ONB-005).
- Phase 5: workflow studio (AUT-001, APR-008, AU-15), assistant (AI-*), anomalies (ATT-013, UF-C), scorecard (UF-D), planning (WFP-001), learning (LND-*), engagement (ENG-*).
- Phase 6: public API, webhooks, API tokens (§12-16 to §12-23), PWA (§14-ARCH-3), SSO (PLT-010), second market.
- Privacy rights tooling (§13-PRV-1 to PRV-3, PRV-6): needed before external customers; plan for release 2.

## Release gates (all must pass; see definition-of-done-and-delivery.md)

1. Every in-scope item has DEVELOPMENT COMPLETE status with cited evidence.
2. No critical or high security finding open.
3. Production scanner works end to end in staging (B-01).
4. Backup taken and restore rehearsed on a staging copy (B-07).
5. Migration rehearsed on a production-shaped copy; rollback documented (B-11).
6. Integration and E2E critical journeys pass on the release branch.
7. Internal UAT signed off by named HR users.
8. Owner go decision recorded.

## Modules hidden in release 1

Navigation and API must both refuse modules not in release 1. Known dead links to remove or hide before release: /attendance, /attendance/devices, /attendance/policies (nav-config.ts). The dashboard and ESS placeholders stay hidden behind a real home page or a clearly labelled internal-only notice; they must not be presented as finished.
