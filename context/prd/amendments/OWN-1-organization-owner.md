# OWN-1: The organization owner

| | |
|---|---|
| **ID** | OWN-1 (checked 2026-12-07: no other `OWN-*` identifier exists in `context/`, the PRD or the code) |
| **Type** | PRD amendment and architecture decision |
| **Status** | **Requirement stated by the product owner (2026-12-07): the company's initial Super Admin is its owner and is not an employee.** Implemented and verified locally on 2026-12-07; uncommitted. **OWN-9 and OWN-10 decided by the product owner (2026-12-07), §5.** The PRD author's sign-off is pending, as for RBAC-OVR-1. Not formally accepted. |
| **Amends** | PRD §7 (roles): Super Admin. §7 rule 8 as already amended by RBAC-OVR-1. PLT-001 (tenant creation). PLT-004 (RBAC). §6.3 notifications (a new recipient). |
| **Implemented in** | Migration `20261209100000_organization_owner`; `lib/access/ownership.ts`, `rbac.ts` (`OWNER_PERMISSIONS`), `access.ts`, `target-protection.ts`, `scope.ts`, `lib/notify/owner-activity.ts`, `modules/tenants/service.ts` |
| **Logged in** | `context/decisions-made.md`, section "OWN-1" |

## 1. Context

Before this change, `createTenant()` created the first administrator as an **Employee** (code `ADMIN-0001`, a join event, a place in the legal entity) and linked their login to it. As a result:

- HR's company-wide employee permissions reached the owner's personal, statutory and medical sections.
- The owner was offered personal self-service: My Shift & Roster, resignation, profile and bank change requests.
- The owner appeared in the workforce.
- Nothing distinguished the owner from any other holder of `super_admin`. That role can be given to anyone (the demo company's Priya holds it and is an employee), so anyone holding it could act on the owner's account.

## 2. Decision

1. **The owner is the company's initial Super Admin.** It is the same `super_admin` role and the same `TenantAdmin` account; there is no separate owner role and no separate dashboard. **The owner is a login, not an employee.** `User.employeeId` is null, and the owner's name is the login's own (`User.name`).
2. **Ownership is recorded explicitly: `Tenant.ownerUserId`.** It is independent of roles. Holding `super_admin` never makes someone the owner, and no role edit, revoke or individual override changes the column. A database trigger refuses any change to it from the runtime tenant role (`hrms_app`), so no tenant API can move ownership. Every role refuses an owner or legacy record belonging to another tenant. A second trigger refuses linking the owner's login to an employee record. Transferring ownership is **not** built (out of scope).
3. **Owner authority is central.** `loadAccess` reads ownership on every request, and `buildAccess(owner: true)` adds `OWNER_PERMISSIONS` at `all` **after** every individual Deny. `OWNER_PERMISSIONS` is every permission key except personal self-service (`attendance:check-in`, `leave:apply`, `resignation:submit`) and the reserved keys. So:
   - neither losing roles nor an individual Deny reduces the owner's authority;
   - a permission key added by a later module is the owner's automatically;
   - the owner holds no segregation-of-duties pair.
   `resolveUsersWithPermission` includes the owner. The owner always needs a second factor (`isMfaRequired`).
4. **Authority is business authority only.** Tenant isolation (scoped client + RLS: an owner of company A is nobody in company B), validation, locked periods, append-only records, the effective-dated history, the second factor and the audit trail all still apply. The owner performs administrative changes **directly**: no subordinate approval is asked for or simulated. The audit row names the owner as the actor.
5. **Only the owner changes the owner's account.** This covers roles, main role, individual permissions, disable, sessions and second-factor reset (`assertNotOwnerAccount` and the owner check inside `target-protection.ts`), and it holds whatever the actor's permissions: another Super Admin, HR Admin, a custom role, several roles, individual Allows. The Fix 09 / PLT-004 protections are unchanged and still apply to everyone else.
6. **No personal employment features for the owner.** The owner's access carries no employee record (`access.employeeId = null`, even where a legacy link remains). Every self-service route already reads that field, so My Shift & Roster, resignation, profile and bank change requests, leave and attendance self-service all refuse. `/me` returns `owner: true` with no employee name or code, and the web hides the personal items, "My workspace" included. `/requests` is the owner's **approval inbox only** — "Pending approvals" and "Request history" — with no profile change form, phone form or "My requests" (decided by the `owner` flag, not the role or employee link). The owner's own account (name, password, second factor, sessions) is managed in Personal Settings, with no approval. Administration screens are unchanged.
7. **Legacy owner records (tenants created before OWN-1) stay, outside the workforce.** `Tenant.legacyOwnerEmployeeId` points at the old `ADMIN-0001` record. It is not deleted, not marked exited and its history is kept, but no scope reaches it:
   - `resolveVisibleEmployeeIds` and `canReachEmployee` leave it out, so directory, export, rosters, shift assignment, bulk runs, onboarding, resignation and document lists, and every by-id read or write treat it as not found (404);
   - `assertMayChangeEmployeeAccount` refuses it;
   - the user-link picker and invite refuse it;
   - seat counts leave it out.
8. **The owner hears about what others do.** `writeAudit` calls `notifyOwnerOfActivity` in the same transaction. For the actions listed in `owner-activity.ts` RULES, done by someone other than the owner, the existing `notify()` sends one of two types:
   - `OWNER-ACTIVITY`: general, optional, low priority, so it can be digested;
   - `OWNER-SECURITY-ACTIVITY`: security category, so mandatory, and urgent. It covers role changes, role permission changes, individual permission changes, applied bank and statutory detail changes, account status (disable, lock-out), administrative authority (role assignment and revocation, protected-data grants) and security configuration (sign-in policy, role MFA rules, second-factor resets). Salary changes join it when payroll exists.
   So a rolled-back change tells nobody, a retry tells the owner once, and a bulk run (which writes one summary audit row) gives one summary notice. The text names the activity, the actor and the employee or thing affected, never a protected value. Reads, sign-ins, drafts, single approval steps, system jobs and employees' optional-holiday picks are not sent.

## 3. Existing tenants (migration data step)

The owner is identified only when **all** of these hold, and exactly one login matches:

- a `tenant.create` audit row exists;
- the login's primary role label is `tenant_admin`;
- the login holds `super_admin` granted by the creating platform admin;
- the login is linked to the tenant's `ADMIN-0001` record;
- that record's `join` event was recorded by the same platform admin.

Otherwise the tenant is left without an owner and named in a NOTICE. For an identified owner: ownership and the legacy record are recorded, `User.name` is filled from the employee's name, and the link is removed **only** when nothing depends on the record as a person. Every change writes a system audit row.

Local results (2026-12-07; rehearsed first on a copy of the backup):

| Tenant | Result |
|---|---|
| `sph` | Owner established; legacy record unlinked (only the join event depended on it). |
| `study` | Owner established; **link kept**, because the legacy record is the primary reporting manager of 3 employees (decision OWN-9, decided: keep for now). The owner approves those employees' requests as their reporting manager. The record is still outside the workforce, HR cannot read or change it, and the link gives the owner no self-service. |
| `acme-textiles` (seeded, no `tenant.create` row) | Not identified by the migration. The seed now defines its owner, Rajiv Bansal (`owner@acmetextiles.in`, no employee record). Priya (ACM-0001) stays a Super Admin who is an employee. |

## 4. Effect on existing specs and rules

| Spec / rule | Effect |
|---|---|
| PLT-001 / spec 08 tenant creation | No `ADMIN-0001` employee, no join event. Owner login with a name, recorded on the tenant. Invitation, role templates, document types, schedules and the resignation chain are unchanged. |
| PLT-004, spec 25/26, Fix 09 | The owner's authority comes from ownership, not a template. Holding `super_admin` alone is no longer the top of the hierarchy: another Super Admin cannot change the owner. Last-Super-Admin and SoD rules are unchanged. |
| RBAC-OVR-1 / spec 78 | An individual Deny or Allow on the owner has no effect on their authority. Only the owner could change the owner's overrides, and the owner cannot change their own (existing rule), so none can be set through the API. |
| Spec 26a (`/me`) | New `owner` field (documented in OpenAPI). |
| Spec 27 field protection | The owner holds `field:*` read and write, including salary and bank, as complete organizational authority (OWN-10, decided by the product owner). Another Super Admin still gets salary and bank only by FieldGrant, as the PRD matrix says. |
| Spec 40 self-service | The owner gets no personal request features on `/requests`, and the submission APIs refuse them (403), including the legacy-linked `study` owner. Their approval inbox is unchanged. |
| Spec 35 | Unchanged for employees. The owner has no employment history. |
| Spec 47 resignation | The owner cannot submit one. HR may no longer change a **protected administrator's** contract notice term or exit terms without authority over them (gap closed; `accept` already had the check). |
| Spec 36 documents | Uploading to, or removing from, a protected administrator's record now needs authority over them (gap closed). Own documents are unchanged. |
| Spec 48 / 49 | The owner has no holiday calendar or shift. The legacy record is out of rosters and bulk assignment. Holiday and shift changes notify the owner. |
| Spec 30 / 45 notifications | Two new catalogue types. The PRD §16 table should list them. |

## 5. Decisions and open items

- **OWN-9 (decided by the product owner, 2026-12-07): keep `study`'s legacy reporting relationship for now.** The three employees are not moved to HR or another manager. The owner may supervise them and approve their requests without being an employee: routing resolves the manager step to the owner's login, and the owner's authority covers it. The legacy record stays out of the directory, exports, workforce counts, shift assignments, rosters, bulk selections, attendance, leave, resignation and payroll eligibility (all go through `resolveVisibleEmployeeIds` / `canReachEmployee` / `workforceWhere`), and HR cannot read or change it. *Future, not built:* a reporting authority that is not an employee (a reporting line to a login), so that such a link is no longer needed. That should be its own amendment when another company needs it.
- **OWN-10 (decided by the product owner, 2026-12-07): full owner authority.** The organization owner has complete administrative authority over their own organization: employee personal, bank, salary, statutory and employment details, departments and designations, roles and permissions, individual overrides, company policies, and every existing and future organizational management function. It needs no separate grant and no subordinate approval. Sensitive data stays protected by legal requirements, the second factor and the audit trail. It comes **only** from `Tenant.ownerUserId`: holding `super_admin` gives none of it. *PRD-author sign-off of this amendment is pending.*
- **OWN-16 (revised 2026-12-07): the owner replaces, never turns off, their second factor** — see `decisions-made.md` OWN-16. Recovery from a lost phone is a recovery-code sign-in followed by a replacement; the account always has a confirmed factor.
- **OWN-18 / OWN-19 (2026-12-07):** `study`'s reports show the owner by name with an "Organization owner" label and no profile link; employee-only pages tell the owner "This feature is only available to employees."
- **OWN-11 (not built): ownership transfer.** Ordinary administrators cannot change ownership; the trigger refuses the tenant runtime role. There is no routine way to change it. **Exceptional platform-level recovery** (e.g. the owner has died or left the company, or the account is lost with no recovery codes): only platform staff, only on a written request verified out of band by the company's legal representative, recorded as a platform incident. The change is one audited statement as `hrms_platform` setting `Tenant.ownerUserId` to an existing active login of the same tenant (the trigger checks that), followed by an `AuditLog` row with the reason, and resetting the new owner's second factor so they enrol themselves. It is never part of a migration or a deploy. A proper transfer feature (owner-initiated, with confirmation by both parties) is future work.

## 6. Future modules

Payroll, overtime, leave and attendance processing get owner authority automatically: new permission keys are in `OWNER_PERMISSIONS` unless they are personal self-service or reserved. They get owner notices by adding their audit action to `RULES` in `lib/notify/owner-activity.ts`, as security for money and permissions: salary or salary-structure changes, payroll runs and approvals, bank payment changes, overtime approval. Workforce selections must go through `resolveVisibleEmployeeIds` or `workforceWhere`, so that legacy owner records stay out.
