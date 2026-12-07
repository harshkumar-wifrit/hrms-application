# RBAC-OVR-1: Individual user permission overrides

| | |
|---|---|
| **ID** | RBAC-OVR-1 (checked 2026-12-06: no other `RBAC-*` or `OVR` identifier exists in `context/`, the PRD or the code) |
| **Type** | PRD amendment and architecture decision |
| **Status** | **Requirement approved by the product owner (2026-12-06). P0 design decisions D-78-1 to D-78-6 approved by the product owner (2026-12-06), §5.** The PRD author's sign-off is pending (the same position as PRD-1 to PRD-5 in `decisions-made.md`): not a blocker for implementation under CLAUDE.md (the deviation is logged and owner-signed), but required before formal acceptance. |
| **Amends** | PRD §7 "Rules that apply across roles": rule 8 (multi-role union), with knock-on effects on rules 1, 2, 4, 6 and 7. PRD §6.1 PLT-004 (RBAC). |
| **Implemented by** | Spec 78, `context/features/phase-2/78-individual-user-permissions.md` (P0 in implementation, uncommitted) |
| **Logged in** | `context/decisions-made.md`, section "RBAC-OVR-1" |

## 1. Context

PRD §7 gives permissions to **roles only**. Rule 8 says "a user's effective access is the union of their roles". Specs 25, 26 and 26a and Fix 09 build exactly that: `UserRole` → `RoleGrant`, folded by `buildAccess` (`apps/api/src/lib/access/rbac.ts`), loaded on every request by `loadAccess` (`lib/access/access.ts`). The only per-person mechanism is `FieldGrant` (spec 27). It is read-only, covers protected field groups, and can only *widen* access.

The owner has approved a new product requirement: an administrator must be able to change **one person's** permissions without touching the role that person shares with everyone else. That means granting a permission the person's roles lack, or removing one that their roles give. A pure union cannot express "remove", so the PRD's model has to change. CLAUDE.md requires that change to be written down and signed off, and never resolved silently in code. This document is that record.

## 2. Decision (approved requirements)

1. **Roles stay the default.** A user's access starts as the union of their active roles, exactly as today. Nobody needs an individual override.
2. **Individual overrides add to the role model and do not replace it.** For each permission, an override is either **Allow** (with a scope) or **Deny**. With no override the permission is **Inherit**: the role result unchanged.
3. **Deny intentionally changes the union-only behaviour.** An individual Deny removes the whole permission from that one user's effective access, even when one or more of their roles grant it. This is the amendment to PRD §7 rule 8, which now reads:
   > *A user's effective access is the union of their roles and their individual Allow overrides, minus their individual Deny overrides; segregation rules are evaluated across all of them.*
4. **Shared role templates are never modified.** No individual override writes to `RoleDefinition`, `RoleGrant` or `UserRole`, or to the templates in `role-templates.ts`.
5. **New employees inherit by default.** A new user has no override rows. Their access is exactly their assigned roles.
6. **Changes are isolated to one person.** An override belongs to one user in one tenant and affects nobody else.
7. **Resolution is server-side and central.** Effective permissions are computed only by the existing `loadAccess` → `buildAccess` path. `can`, `hasPermission`, `resolvedGrant`, `withTenant`, `/me`'s `permissions` and every scope helper then see the effective result. No parallel permission system and no client-side resolution.
8. **Existing hard boundaries keep the final say.** Tenant isolation (scoped client + RLS, 404 for another tenant), segregation of duties, field-level protection (`FieldGrant` stays the only per-person route to protected field reads), workflow authorisation (approval engine rules, "nobody approves their own"), the own-record rule (`assertNotOwnRecord`), MFA requirements, non-delegable permissions, the last-active-Super-Admin rule and "nobody can raise their own permissions" (PLT business rule) all keep applying on top of the effective result. An override never bypasses any of them.

## 3. Effect on the PRD's other rules

| PRD rule | Effect |
|---|---|
| §7 rule 1, field-level protection | Unchanged. `field:*` keys cannot be overridden. Protected reads are lifted only by `FieldGrant`. An individual Deny of a field group is out of scope (P1, needs separate approval). |
| §7 rule 2, segregation of duties | Extended. SoD is evaluated on role grants ∪ individual Allows. A Deny never *cures* a conflict. |
| §7 rule 4, delegation | Unchanged list of non-delegable keys. Role administration and audit keys also cannot be overridden. A Deny of `approval:act` also stops the person acting as a delegate (spec 78 §8.6). |
| §7 rule 6, permission-change audit | Applies in full. Every Allow, Deny, return to Inherit, reset and automatic revocation records who, when, old and new state and the reason, **and notifies the affected user**. |
| §7 rule 7, access review | Extended. Active overrides are listed in the access review and can be confirmed or revoked. |
| §7 rule 8, multi-role union | Amended as in §2.3. |
| PLT "Nobody can raise their own permissions" | Applies in full. Changing one's own overrides is refused. |
| PLT "A role change takes effect on the next request" | Applies to overrides too: no cache, read on every request. |

## 4. Authority

Individual permission administration reuses **`role:manage`**. No new permission key is added. Every write re-reads the actor's authority inside `lockRoleAdministration` (`resolveRoleAdminAuthority`, Fix 09 decision 09-2/09-6). `role:manage` and `role:assign` are never individually grantable or deniable.

## 5. Implementation decisions (approved by the product owner, 2026-12-06)

Recorded in full in spec 78 §20. In short:

- **D-78-1 eligibility.** Every one of the 45 keys is classified: A (Allow and Deny), B (Deny only), C (Allow only), D (protected, no individual overrides), E (stays on `FieldGrant`). `employee:write` also offers `self` (the owner's acceptance case), which reaches only the Personal & Contact, Education and Emergency-contact sections of one's own record. Unknown and new keys are ineligible until classified. An Allow never bypasses own-record, contract-notice, official-field, statutory/bank, document-ownership, approval-eligibility, tenant, SoD, MFA or workflow rules.
- **D-78-2 notice.** A minimal in-app notice to the affected user in P0, through `notify()`. Email and advanced notices are P1.
- **D-78-3 open approvals.** A change that would leave a pending approval step with an ineligible approver is refused (409, naming the requests), checked in the same transaction. No automatic re-routing in P0.
- **D-78-4 administrators.** Another administrator's eligible permissions may be managed under every Fix 09 restriction (no self, no cross-tenant, no beyond-authority, protected administrators only by someone who could revoke their admin roles, same lock and live re-read).
- **D-78-5 MFA.** Not required for ordinary Allows. Administration obeys MFA enforcement; existing mandatory requirements stay; an Allow of an MFA-protected capability enforces it; a Deny never removes one; local relaxation never affects production.
- **D-78-6 uniqueness.** One active override per tenant, user and permission. Multi-target overrides are P2.

## 6. Consequences

- `loadAccess` gains one indexed query per request. The spec 42 performance baseline must be re-run.
- Code that reads role grants directly (not through `loadAccess`) must be changed or justified. Spec 78 §11 lists every such path found on 2026-12-06.
- A new tenant table, `UserPermissionOverride`, with RLS, append-only history and restricted grants (spec 78 §9).
- The PRD traceability file gets an amendment row when spec 78 changes a status, in the same commit (`context/prd-traceability.md` rule).
