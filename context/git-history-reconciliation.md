# Git history reconciliation report (read-only analysis, 2026-12-06)

**Scope:** analysis only. Nothing was merged, rebased, rewritten or pushed. `--allow-unrelated-histories` was not used.

## 1. The two histories

| | Development history | "Original" history |
|---|---|---|
| Root | `446b648` "Initial commit: HRMS application" (2026-12-04 16:13 +0530) | the original project's root (139 commits on `main`) |
| Tip | `a3b581b` Fix 09 (local `feature/relaxed-dev-password-policy`) | `032ee64` "feat(hrms): add department-based resignation approval workflows" (2026-12-04 16:06 +0530) |
| Branches | `feature/relaxed-dev-password-policy`, `wifrit-main` = `wifrit/main` = `a36875a`, `feature/48-holiday-calendars`, `fix/09-role-change-authority` | `main`, `feature/40-self-service-requests` (= `032ee64`), `feature/39-approval-chain-config` and `feature/41-bulk-import-export` (= `f3b6f47`), `harsh` = `origin/harsh` = `origin/main` = `f0fea6b` (spec 38), `origin/chore/phase-2-specs` (`ce96b33`) |
| Remote | `wifrit` (public `harshkumar-wifrit` repo) | `origin` |
| Merge base | — | **none** (`git merge-base HEAD main` is empty) |

## 2. Key finding: the development root is a snapshot of `main`

`git diff main 446b648` shows **2 files and 4 lines**. Both are anonymisations of a personal name in static prototype fixtures:

- `context/references/ui-prototype/admin-tenant-detail.html`: "Atul Ranjan" → "Platform Admin" (3 rows)
- `context/references/ui-prototype/assets/app.js`: the `super_admin` demo name and email → "Platform Admin" / `admin@platform.in`

This matches the stored preference "publish to a new remote as one fresh commit; no old commits/authors". `446b648` is `main`'s tree (`032ee64`, made 7 minutes earlier) committed as a fresh root.

**This means the report that Spec 39 and department resignation chains are missing from the development history is not correct.** Both are in it:
- Spec 39 (approval chain configuration): `apps/api/src/lib/approvals/chains.ts` and `chain-preview.ts` are tracked at `446b648`.
- Department resignation chains: migration `20261204120000_resignation_department_chains` and `lib/approvals/resignation-chain.ts` are tracked at `446b648`.

## 3. Features in each history

| Feature | `main` (`032ee64`) | Development (`a3b581b`) |
|---|---|---|
| Specs 01–15, 21–39, fixes 01–08 | yes | yes (via the snapshot) |
| Spec 40 self-service, 41 bulk import (as integrated before the snapshot) | yes | yes |
| Specs 42–47 work present before 2026-12-04 16:06 | yes | yes |
| Department-based resignation chains (`032ee64`) | yes | yes |
| **Spec 48 holiday calendars** (`4359572`) | **no** | yes |
| Cross-platform embedded-DB test path fix (`228c6c3`) | **no** | yes |
| **Fix 09 role-change authority** (`a3b581b`) | **no** | yes |
| Uncommitted work (password policy, personal/contact editing, notice period, etc.) | — | working tree only |

**Missing from development:** nothing found, apart from the real author name in the two prototype files, which was removed deliberately.
**Missing from `main`:** Spec 48, the test path fix and Fix 09 (three commits, about 97 files and 8.3k lines).

## 4. Migration differences

`main`: 36 migrations. Development: 37. The only difference is **`20261205100000_holiday_calendars`**, present in development only. Every shared migration has the same directory name. Byte-for-byte content was not compared migration by migration, but the tree diff in §2 shows no migration file differs.

The local dev database (`apps/api/.dev-db`) has 37 applied and 0 pending, so it is on the development history.

## 5. Authorization differences

- Fix 09 exists only in development. On `main`, the main-role change, invite and disable are guarded only by `settings:manage`, and `canManageRoles` is computed at request start. This is the privilege-escalation path Fix 09 closes (decisions 09-1 to 09-6). **`main` should be treated as carrying a known P0 authorization defect** until it is retired or receives Fix 09.
- Spec 48 adds `holiday:manage` (Super Admin, HR Admin) and its back-fill migration on development only.
- Role templates and the permission catalogue are otherwise identical.

## 6. Potential source-code conflicts in a future merge

There is no merge base, so Git would treat every file present on both sides as added on both sides. Because the trees are almost identical, a merge would mostly be noise. The only real content differences are §2's two files (prototype fixtures, choose the anonymised version) and the development-only commits, which `main` does not touch. The local branches `feature/39`, `feature/40` and `feature/41` and the `spec41` worktree are on the original history. Any work done there after 2026-12-04 16:06 would be the real conflict risk. None was found on those branch tips (all are at or before `032ee64`). The `spec41` worktree was not inspected for uncommitted changes, by instruction.

## 7. Recommended strategy (not carried out)

1. **Adopt the development history as canonical.** It contains all of `main` plus newer work, and it is the one published to `wifrit`.
2. Do **not** merge the histories (`--allow-unrelated-histories` would add an orphan graph and a large meaningless merge commit, and would bring back the old authors, against the stored "fresh history" preference).
3. Archive the original history read-only: tag `032ee64` (for example `archive/original-main`) and keep `origin` as an archive remote. Retire local `main` as a working branch, or point it at the development tip, only with the owner's approval because it changes what `main` means locally.
4. Before retiring, check the `spec41` worktree and the `feature/39/40/41` branches for any uncommitted or unpublished work, and move such work across by cherry-pick or patch only after review.
5. Update CLAUDE.md's "merge to `main`" workflow step to name the canonical branch (`wifrit-main`, as stored in memory) once decided.
