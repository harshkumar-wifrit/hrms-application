# Phase 1 security exceptions register (Spec 42, reconciliation 2026-12-01)

Status: open items for owner review. Nothing here is approved as accepted. Each row names what was verified, what remains, and what would close it. Companion documents: `phase-1-reconciliation-plan.md` (decisions D1–D5) and `spec-42-progress.md`.

## Resolved in the verification candidate (implemented and tested)

| ID | Item | What changed | Evidence |
|---|---|---|---|
| D1 | Import staging retention | Erased encrypted staging: uploaded/validated/failed batches 30 days after `stateChangedAt`; committed batches' skipped rows 7 days after `committedAt`. Daily per-tenant job `core-hr.import.staging-purge` at 00:20 tenant time. One audit row per purged batch (`employee.import.staging_purge`), counts and status only. | Migration `20261203100000_import_staging_retention`; `import-retention.ts`; unit `import-retention.test.ts` (10); integration `import-retention.int.test.ts` (4) |
| D3a | Auditor personal profile | `employee:read-personal` changed from `all` to `masked`. The engine now records `masked` as a flag so it survives a union with a wider role. The personal section is returned redacted (set values as the mark; gender and marital status null; no education or emergency contacts). Existing tenants migrated by `20261203110000_auditor_personal_masked`, system Auditor role only. | Unit `masked-reach.test.ts`, `employee-personal-mask.test.ts`; integration `employee-record.int.test.ts` (Auditor personal test), `auditor-personal-migration.int.test.ts` (3) |
| D2 | Refresh-token reuse audit | Preserved unchanged: `auth.refresh_reuse` written in the family-revocation transaction; registered in `audit-actions.ts`. | Unit `modules/auth/service.refresh-reuse.test.ts`; integration `sessions.int.test.ts` |
| FIX-09 | Role-change authority on Settings → Users (P0, 2026-12-05) | The main-role change, the invite and disable were guarded by `settings:manage` alone, so a non-Super-Admin could promote anyone (or a second account of their own) to Super Admin and disable the last Super Admin. They now need `role:assign`, plus `role:manage` for a role that manages roles, read from live grants inside the role-administration lock. The last active Super Admin is protected on disable, and an invited login no longer counts. Not committed; awaiting owner review. Role editing, cloning, MFA rule, (de)activation and access-review confirm also re-read `role:manage` inside the lock (09-6). See `fixes/09-role-change-authority.md`, decisions 09-1…09-7 | Integration `role-change-authority.int.test.ts` (33); unit `user-service.test.ts`, `role-service.test.ts`, `role-guards.test.ts`, `access-review-service.test.ts` |

## Finance Executive `approval:act: all` (D3b): grant kept; read exposure FIN-2 fixed

Verified (integration `finance-approval-authorization.int.test.ts`):

- **Assigned steps.** A request not assigned to the caller is not visible to them (FIN-2 below), so deciding it is a 404 whatever their reach. A visible request whose step sits with someone else is refused with 409 "not waiting on you": `decideApproval` calls `delegatedApprover` for any step not resolved to the actor, and that returns 409 unless a valid delegation exists. The `approval:act` reach check runs only for the caller's own step.
- **Segregation of duties.** A Finance Executive cannot decide their own request while its step sits with another approver (409, request stays pending).
- **Tenant isolation.** Another tenant's request is a 404 for a Finance Executive here, for both read and decide.
- **Legitimate path.** A Finance Executive decides a step assigned to them through a direct chain (200).
- **Approval-chain authorisation** (requester, subordinate line and earlier approvers are never chosen) is covered by the existing `approvals.int.test.ts` suite, which passes.

FIN-2 (read visibility): **fixed in the verification candidate (1 December 2026), awaiting owner review.**

| ID | Exposure (was) | Fix | Evidence |
|---|---|---|---|
| FIN-2 | `canSeeRequest` admitted any `approval:act` reach over the requester, so a Finance Executive (`approval:act: all`) could READ the detail of requests assigned to other people in the tenant. | `canSeeRequest` (`lib/approvals/engine.ts`) no longer treats an org-wide `approval:act` as a read grant. A request is visible to: the requester; anyone a step was routed to or acted by; a delegate of the pending approver on covered days; `approval:configure` reach (HR Admin, Org Admin, Super Admin: the grant that may also reassign); line-management `approval:act` reach (team chain or an entity/branch/department target: the manager above, the department head); `audit:read` at `all`. Tenant isolation is unchanged (404). Every read path uses `canSeeRequest`: request detail, decide/withdraw/reassign, profile-change detail; the inbox and "my requests" lists are already assignment- or requester-filtered. | `finance-approval-authorization.int.test.ts`: FIN-2 is now a normal `it` (Finance → 404; assigned approver → 200). Finance deciding an unassigned step is now 404 (was 409), the same answer as for an out-of-line manager in `approvals.int.test.ts` §9. Spec 37 §9 visibility (requester, approver, manager above, HR, auditor) still passes. |

The `approval:act: all` grant on Finance Executive is kept unchanged: it remains the authority to decide steps routed to Finance by a chain, and it no longer confers read access. Notification recipient filters (`engine.ts` NT-01/02/03 `visibility: approval:act`) only reach people a step is already routed to and HR Admin holders, who keep visibility. Owner to confirm this visibility rule; the grant itself is no longer an open exposure.

## Known gaps in the Auditor change

| ID | Gap | Action needed |
|---|---|---|
| A-1 | Custom roles cloned from the Auditor before this change keep `employee:read-personal: all`. The migration only changes the platform's system role. | Owner decision per tenant. To list the affected rows on each tenant: `SELECT r.tenant_id, r.code, g.scope FROM "RoleDefinition" r JOIN "RoleGrant" g ON g."roleId" = r.id WHERE r."basedOn" = 'auditor' AND r."isSystem" = false AND g.permission = 'employee:read-personal' AND g.scope = 'all';` |
| A-2 | Full-profile reads and the profile-change approval path are unchanged for every other role. `masked` never grants the full read: `canReachEmployee` returns false for a masked-only grant (unit-tested). | None. Recorded so the owner knows the masked path was verified, not assumed. |

## Remaining exceptions from the owner file (not changed in this pass)

| ID | Item | State |
|---|---|---|
| D2b | Six other audit exemptions (logout, mfa setup, policy preview, read-all, read one, approval chain preview) | Recommended: accept. Owner to record. |
| D4 | Embedded Postgres as CI evidence; Neon run required before merging migrations and tenant-scope changes (CLAUDE.md) | Pending. A merge gate, not an acceptance item. |
| D5 | Dependency upgrades for production audit fixes (cross-spawn, ip-address, vite, vitest, fast-uri, concurrently); 7 dev-only moderate findings | Owner sign-off on the cross-spawn diff. |
