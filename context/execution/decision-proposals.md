# Decision proposals (not finalised; each needs product-owner approval)

Engineering does not finalise these. Each proposal gives the recommended direction, alternatives, risks and migration impact. Implementation of the affected area waits for approval; unrelated work continues.

## Proposal 1: Leave balance as a ledger (PRD section 11, LVE-005)

PRD: "Leave balances are not stored: the balance is the sum of that employee's leave ledger entries for the leave type." Also AU02 requires idempotent ledger postings, and §17-HR-2 requires property tests.

Existing code: `LeaveBalance` (schema.prisma) stores `entitled` and `used`. No route or service writes or reads it yet.

Recommended direction: follow the PRD. Build a `LeaveLedger` table of signed postings with an idempotency key, and compute balance as the sum. Keep `LeaveBalance` as a read-side cache only if performance requires it, rebuilt from the ledger.

Alternative A: keep stored balances with a posting history. Simpler, but two sources of truth and it contradicts the PRD wording.

Alternative B: store balances and drop the ledger. Contradicts PRD section 11 and the acceptance criterion that policy changes leave a transparent adjustment.

Risks: low data volume today, because no leave module is built. The main risk is building on the wrong model before Wave 2.

Migration impact: none on existing data, because no rows are written to `LeaveBalance` by the application. Drop or convert the table only after the decision, in an expand-then-contract migration with a reconciliation check.

Blocks: leave build (Wave 2, W2-4). Does not block Sprints 1 to 4.

Decision needed: approve the ledger model, and whether LeaveBalance is kept as a cache.

## Proposal 2: Employee assignment to one department, designation and branch at each date (PRD PLT-001, section 11)

PRD: each employee belongs to exactly one legal entity, one department, one designation and one branch at any date.

Existing schema: `legalEntityId` is required; `departmentId`, `designationId` and `branchId` are nullable. Employment events and projections already store these.

Recommended direction: require the department and designation from creation (PRD says "at any date"). Keep branch required if the tenant has branches, with a per-tenant setting. Do not add database NOT NULL constraints until existing rows are checked.

Steps before any constraint:
1. Count existing employees with null department, designation or branch, per tenant (read-only query on the test or staging copy, never production).
2. Decide a default: a holding department and designation per tenant, or require HR to fix rows before the constraint is applied.
3. Update the create form and the employment-event validation to require the fields.

Alternatives: keep optional fields and record them as a documented exception in the PRD (requires the owner to approve a deviation). Or accept nullable and enforce through application rules only.

Risks: breaking imports, existing employee rows, and the seed. Duplicate-check and directory queries assume present values.

Migration impact: a backfill decision is needed; no destructive change.

Blocks: official email uniqueness (§11-18) and bulk import validation (PLT-009). Does not block the approval work.

Decision needed: approve the requirement, the backfill approach, and whether branch is mandatory for tenants without branches.

## Proposal 3: Approval escalation fallback (PRD APR-004, section 6.2, section 16 NT-03)

Resolved 24 Nov 2026: HR Admin only, recorded as Spec 39 decision 39-1 in `context/decisions-made.md`. The proposal text below is retained as historical context; its decision request and release block no longer apply.

PRD: when a step has no eligible approver, the request escalates to HR and an alert is raised. Escalation at 100% of SLA goes to the next approver.

Existing code (verified): routing.ts gives HR Admin holders first, then Super Admin holders as a last resort. The stated reason is so a request is never stuck. The decision log records this as an extra beyond the PRD.

Recommended direction: follow the PRD. Fallback is HR Admin only. If no HR Admin can take the step, the request is not silently passed to Super Admin. Instead it is marked stuck, the owner gets an NT-24 style alert, and the step is reassigned by an authorised person with an audit entry (the PRD's HR reassignment rule in section 6.2 Permissions).

Alternative A: keep HR then Super Admin, and record the deviation with owner sign-off. Keeps requests moving in small tenants with no HR Admin.

Alternative B: HR Admin, then the department head, then Super Admin only if the owner approves.

Risks: under the recommended option, a tenant with no HR Admin can stall approvals. That risk must be shown in the alert and the onboarding checklist.

Migration impact: none on data. A code and test change only.

Blocks: release of any approval workflow in Sprint 2. Spec 39 can be built without this change, but the release gate needs the decision.

Decision needed: approve the fallback rule. Engineering will not change it until then.

## Proposal 4: Biometric devices (PRD ATT-011, Phase 2 optional) versus repo pause (PRD-1)

Existing decision: `context/decisions-made.md` PRD-1 pauses specs 16 to 20 (biometric receiver to dashboard) and keeps the device registry (spec 15). The entry is marked not yet signed off by the PRD author.

PRD: biometric integration is optional in Phase 2, with idempotent import and duplicate suppression (ATT-011, section 12 integration catalogue).

Recommended direction: keep biometric work paused until attendance foundations (W2-1, W2-2) are complete. Keep all biometric requirements (ATT-011, §12-4, PRD section 12 device rows) in the backlog with status PENDING OWNER DECISION. Resume after the owner confirms the device list (open question Q-1).

Alternatives: resume now in Sprint 3 (not recommended: attendance itself is not built), or drop the requirement (not allowed by the PRD).

Risks: customers may expect device import in their first attendance release.

Migration impact: none. The device registry and the device-user mapping tables already exist.

Decision needed: confirm PRD-1 and the Q-1 device list.

## Proposal 5: Authoritative PRD copy and existing traceability file

Files:
- `context/prd/hrms-prd.md` (repo copy, same title and date as the PRD supplied on 23 Nov).
- `context/prd-traceability.md` (existing; 225 IDs; totals 32 Done, 13 Partial, 180 Not started).
- `context/execution/prd-traceability-authoritative.md` (new; 521 rows from the supplied PRD; 58 complete, 97 partial, 333 missing).

Comparison performed (23 Nov): the requirement identifiers in the repo copy and in the supplied PRD match. Only formatting differs: the repo writes AU-01 and UF-K, the supplied PRD prints AU01 and UFK. Text was spot-checked on distinctive phrases; a full line-by-line text diff has not been run.

Recommended direction: the supplied PRD becomes authoritative. Replace context/prd/hrms-prd.md with it only after owner approval, and keep the old copy in the repo history. Regenerate context/prd-traceability.md from the new matrix in the same change, so the status counts agree. Do not overwrite either file until approved.

Alternative: keep the repo copy and record the supplied PRD as a version change in decisions-made.md.

Risks: two traceability files with different counts will confuse status reporting. The existing file's 32 Done is lower than the 58 complete in the new matrix; the likely cause is a different counting method and scope (the old file counts 225 IDs against a repo PRD copy; the new matrix counts 326 PRD-keyed rows plus 195 section-reference rows, and includes code-level completion for infrastructure items). This is an assumption: it has not been checked row by row. It must be explained before either count is quoted.

Decision needed: which PRD is authoritative, and whether the traceability file is replaced or merged.
