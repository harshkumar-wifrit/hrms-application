# Phase 1 threat model (Spec 42 §5, PRD §13 "Secure development", §17)

Status: **reviewed locally on 2026-12-01 against the combined Phase 1 candidate** (`C:\Users\hkhar\OFFICE\hrms-phase1-verification`, Specs 22–41 + Spec 42 work). Not yet reviewed by the owner or a third party. **`security-review` pass done 2026-12-02** on the original repository's branch diff (`main...HEAD` plus the uncommitted Spec 40–43 working tree): no finding at or above the reporting threshold; one non-security data-integrity defect noted (history-import commit resolves `toBranch` by name only — see `spec-42-progress.md`, "Acceptance verification report (2 December 2026)").

Method: STRIDE per trust boundary, then one abuse case per area Spec 42 names. Every mitigation names the code that enforces it and the test that proves it; anything without a test is marked **untested**. Gaps are listed with an owner and the phase they gate.

## 1. Assets

| Asset | Where | Why it matters |
|---|---|---|
| Employee personal data (names, contacts, addresses, dependents, education, emergency contacts) | `Employee*` tables | DPDP / privacy; cross-tenant exposure is the worst bug class here |
| Protected fields: bank accounts, statutory identifiers (PAN …), medical, disciplinary (salary in Phase 2) | encrypted columns (spec 27, AES-256-GCM envelope + keyed hash) | fraud (bank change), identity theft |
| Credentials: password hashes, TOTP secrets, recovery codes, refresh tokens, invite/reset links | `User`, `RefreshToken`, auth-link tables | account takeover |
| Authority data: role definitions, grants, user roles, field grants, approval chains, delegations | `RoleDefinition`/`RoleGrant`/`UserRole`/`FieldGrant`/`ApprovalChain`/`Delegation` | privilege escalation |
| Audit log | `AuditLog` (append-only, trigger-enforced) | non-repudiation; evidence |
| Documents | object storage (S3 or local in dev), `Document` rows | personal documents |
| Import staging | `ImportRow` (encrypted payloads) | bulk personal data at rest |
| Secrets | `.env` (JWT secrets, `FIELD_ENCRYPTION_KEYS`, `FIELD_HASH_KEY`, DB URLs, SMTP, S3) | total compromise |

## 2. Trust boundaries

1. **Browser ↔ API** (`app.` ↔ `api.` under one parent domain): httpOnly `SameSite=Lax` cookies, CORS to `WEB_ORIGIN` only, `helmet()` headers (`apps/api/src/app.ts`).
2. **API ↔ Postgres**: two runtime roles — `hrms_app` (no `BYPASSRLS`, every statement after `set_config('app.tenant_id')`) and `hrms_platform` (bypasses RLS; login, `/admin/*`, `/iclock/*`, workers, seed). Schema owner used only by migrations.
3. **Tenant ↔ tenant** inside the app (scoped Prisma client + RLS — two independent layers).
4. **Tenant user ↔ platform admin** (`withPlatformAdmin()` vs `withTenant()` — never mixed).
5. **API ↔ worker / job queue** (jobs carry tenant id; worker runs a tenant job inside that tenant's context).
6. **API ↔ external services**: SMTP (`EmailProvider`), S3 (presigned URLs), HIBP password check (fail-open).
7. **Uploaded content** (CSV imports, documents) → parsers, storage, scanner.
8. **Biometric devices → `/iclock/*`** — paused (specs 16–20), not mounted in Phase 1 behaviour beyond the device registry.

## 3. Abuse cases, mitigations and evidence

### 3.1 Tenant isolation (highest severity)
| Abuse | Mitigation | Evidence |
|---|---|---|
| Change `tenantId` in body/query/header | tenantId only from the verified JWT session, resolved server-side (`withTenant`) | `isolation.int.test.ts` (route manifest over every route), `tenant-scope.int.test.ts` |
| Guess another tenant's record id | scoped Prisma rewrites every query **and** Postgres RLS filters as `hrms_app`; foreign id → **404** not 403 | `isolation.int.test.ts`, `rls.int.test.ts`, `audit-completeness.int.test.ts` (bank account cross-tenant 404, nothing written) |
| Forget the tenant filter in new code | RLS with no `app.tenant_id` returns no rows; lint keeps `platformPrisma` out of tenant modules | `rls.int.test.ts`, `lint-boundaries.test.ts` |
| Import / export across tenants | batch rows tenant-owned, composite FK, RLS forced; export uses directory scope | `bulk-import-export.int.test.ts` (cross-tenant batch → 404) |
| Job runs in the wrong tenant | job carries tenant; worker sets context per job | `jobs.int.test.ts` |

### 3.2 Role escalation
| Abuse | Mitigation | Evidence |
|---|---|---|
| Forge `role` in the JWT | token `role` carries **no authority**; access resolved from DB on every request (`resolveAccess`) | `role-template-matrix.int.test.ts` (every user's primary label is `employee`; authority comes only from the template) |
| Grant self a wider role / edit grants | `role:manage` (Super Admin only), `role:assign`; reason required; last Super Admin protected; SoD checked across all held roles; since fix 09 (09-6) every role-administration write re-reads the actor's authority inside the role-administration lock | `role-admin.int.test.ts`, `prd-matrix-gate.test.ts`, `sod.test.ts` |
| Escalate through Settings → Users (main-role change, invite a second account as Tenant Admin, disable the Super Admins) | Fix 09: the three writes need `role:assign`, plus `role:manage` for a role that manages roles (old or new), the same as assign/revoke. Authority is re-read from live grants inside the role-administration lock. Disabling a role administrator needs a revoke's authority. The last **active** Super Admin cannot be disabled, revoked or moved, and an invited login does not count | `role-change-authority.int.test.ts` (33 tests, incl. 4 races and 8 lock-held stale-authority cases; 13 fail against the pre-fix code, 6 more without decision 09-6's check), `user-service.test.ts`, `role-guards.test.ts` |
| Template drifts from PRD §7 | matrix gate over **all 13 templates × all permission keys** (PRD rows + pinned interpretations) | `prd-matrix-gate.test.ts` — negative run on 2026-12-01: changing `manager approval:act` team→all in `role-templates.ts` failed naming it; restored |
| Route guard drifts from template | 13-template sweep over every tenant route | `role-template-matrix.int.test.ts` (125 tests) |
| Targeted scope without a target | entity/branch/department scope grants nothing until targeted (fail closed) | `scope.test.ts`, `role-template-matrix.int.test.ts` |
| Read protected fields without a grant | `shapeFields()` absent/masked/full; field write routes refuse with 403 + `sensitive.denied` | `employee-record.int.test.ts`, field-protection tests |

### 3.3 Authentication and token theft
| Abuse | Mitigation | Evidence |
|---|---|---|
| Steal tokens via XSS | httpOnly cookies, nothing in JS storage; `helmet()` | `auth-hardening.int.test.ts`, `sessions.int.test.ts` |
| Replay a stolen refresh token | rotation; reuse of a revoked token revokes the whole family and writes `auth.refresh_reuse` (reason `rotated_token_reused` / `concurrent_use` / `session_ended`), committed before the 401; no token or hash in the row | `sessions.int.test.ts` (refresh-token reuse audit), `modules/auth/service.refresh-reuse.test.ts` |
| Password guessing | 12-char policy, breached-password check (fail-open), 5-failure lockout, IP/email rate limits | `auth-hardening.int.test.ts` |
| Bypass MFA for privileged roles | password alone → 5-min `mfa_challenge`; required-but-missing factor → restricted session (`403 MFA_ENROLLMENT_REQUIRED`); `MFA_ENFORCEMENT=off` refused in production | `mfa.int.test.ts`, `env` checks |
| Reset-link abuse | single-use hashed links, newest link voids older, reset revokes sessions and notifies user + HR | `auth-hardening.int.test.ts` |
| ~~**Gap:** refresh-token reuse wrote no audit row~~ — **Closed 2026-12-01:** `auth.refresh_reuse` is written. Still open for Phase 3: a security **notice** to the user and HR on reuse (not implemented; the audit row exists). Owner: Security owner. Gates: Phase 3 go-live (monitoring) | — | the audit row: `sessions.int.test.ts`; the notice: not built |

### 3.4 File upload (documents, spec 36)
| Abuse | Mitigation | Evidence |
|---|---|---|
| Upload malware | scan before release; quarantine when retries run out | `documents.int.test.ts` (EICAR) |
| **Gap:** no production virus scanner is chosen — `VIRUS_SCANNER` accepts only `noop`/`eicar`, both refused in production, so production uploads stay quarantined (fail closed) | — | Owner decision (todos.md). Gates document go-live |
| Swap content after the presigned upload | confirm checks stored size and content type against the declared ones | `documents.int.test.ts` |
| Read another person's document | `document:view` scope; presigned download links short-lived; `document.view` audited (throttled) | `documents.int.test.ts` |
| Path traversal in storage keys | server-generated storage keys only | code review (`document-service.ts`), **untested** directly |

### 3.5 Imports and exports (spec 41)
| Abuse | Mitigation | Evidence |
|---|---|---|
| Huge / malformed CSV (DoS) | 5 MB / 5,000-row caps, strict RFC 4180 parser, route-specific body limit | `import-csv.test.ts` |
| CSV formula injection in exports / error files | every cell quoted, formula prefixes neutralised | `import-csv.test.ts`, `bulk-import-export.int.test.ts` |
| PAN leakage through preview / error CSV / audit | PAN omitted from preview and error source columns; keyed hash for duplicates; encrypted staging | `bulk-import-export.int.test.ts`, `phase1-acceptance.int.test.ts` (no PAN in any audit diff, reason, or error CSV) |
| Half-committed import | all-or-nothing default; partial only by explicit choice; reconciliation CSV | `phase1-acceptance.int.test.ts` (300 + 14 bad rows) |
| **Gap:** long commits inside one 15 s transaction (300 rows ≈ 9.3 s measured) — larger files time out | job-backed commit with retries + NT-24 (Spec 41 work in progress, see spec-42-progress.md) | — |
| Export over-reach | `employee:export` + directory scope; protected sections never selected; audited with filters and row count | `bulk-import-export.int.test.ts` |
| Staged data kept forever | erased on commit/cancel; **retention for abandoned/failed batches awaits an owner decision** (no duration invented) | — |

### 3.6 Approval abuse (specs 37–40)
| Abuse | Mitigation | Evidence |
|---|---|---|
| Approve own request / via subordinate | engine excludes requester, their subordinate line, earlier-step approvers; SoD check | `approvals.int.test.ts` |
| Edit a decided step | DB trigger makes closed requests and decided steps immutable | `approvals.int.test.ts` |
| Delegate to escalate | delegate acts with the **delegator's** reach, recorded `delegatedFromUserId`; audited create/revoke | `approval-delegation.int.test.ts` |
| Change a chain to route to an accomplice | `approval:configure`; versioned publish/rollback, in-flight requests keep their snapshot; all audited | `approval-chains.int.test.ts`, `audit-completeness.int.test.ts` |
| Bulk-approve high-risk items | bulk approval refused for non-low-risk request types | `approvals.int.test.ts` |
| Self-service bank change fraud | bank change goes through approval; `bank_change:create`/`approve` SoD conflict defined | `profile-change.int.test.ts`, `sod.test.ts` |

### 3.7 Email and notification injection
| Abuse | Mitigation | Evidence |
|---|---|---|
| Inject template expressions / leak data via a variable | tiny Mustache subset; per-type variable whitelist; whitelists may not name pay/bank/statutory data; unknown variables render empty | `notification-template.test.ts`, `notification-types.test.ts` |
| HTML / script in email | emails are plain text only (`EmailProvider` sends `text`) | `email-provider.test.ts` |
| Header injection via subject | nodemailer encodes header values | library behaviour, **untested** here |
| Notify someone who may not see the employee | `notify()` checks recipient tenant, status, preferences, visibility of the subject employee | `notifications.int.test.ts` |
| Silence security notices | mandatory categories ignore preferences; refusal audited | `notifications.int.test.ts` |

### 3.8 Audit integrity
| Abuse | Mitigation | Evidence |
|---|---|---|
| Delete / edit audit rows | UPDATE/DELETE/TRUNCATE revoked; trigger refuses for every role incl. owner | `audit-v2.int.test.ts` |
| Sensitive mutation without an audit row | ledger of all 103 mutation routes; AUDITED entries must name the writing service and an integration test that asserts the action | `audit-route-registry.test.ts` (negative run: a real unregistered route failed naming it), `audit-completeness.int.test.ts` (23 tests) |
| Secrets in audit diffs | `redactProtectedFields`; bank/statutory diffs carry `[protected]` + last four | `audit-completeness.int.test.ts` |

### 3.9 Supply chain and secrets
| Item | Status on 2026-12-01 |
|---|---|
| Production dependency audit | `npm audit --omit=dev`: **0 vulnerabilities** (was 1 critical cross-spawn, 2 moderate). Dev tree: 7 moderate (typescript-eslint/minimatch; the fixed typescript-eslint 8.73 declares a TypeScript <6.1 peer range, and apps/api uses TypeScript 7.0.2) |
| Young patched versions | `cross-spawn` 7.1.2 (released 2026-11-29), `vite` 8.4.0 (2026-11-26), `ip-address` 10.7.7 (2026-11-28) — security fixes with no older patched release; cross-spawn diff reviewed locally (escaping changes only, same dependencies, no install scripts) |
| Secret scanning | gitleaks step in CI; **not run locally** (binary not installed) and not yet run on GitHub |
| CI exit codes | **fixed**: the integration runner exited 0 on failing tests (embedded-postgres' exit hook called `process.exit(0)`); `global-setup.ts` now preserves the failure code — verified failing run → 1, passing → 0 |

## 4. PRD P1 security items not built (gate Phase 3, not Phase 1)

| Item (PRD §13) | Owner | Gates |
|---|---|---|
| Security monitoring and alerting (failed-login spikes, token-reuse, export spikes) | Security owner / Ops | Phase 3 first customer go-live |
| Incident-response plan (roles, breach notification under DPDP timelines) | Product owner + Security owner | Phase 3 first customer go-live |
| Third-party penetration test before first customer go-live | Product owner (procurement) | Phase 3 first customer go-live |
| Production malware scanner choice (documents) | Product owner | document upload go-live |
| KMS-backed key provider for field encryption (Q-8) | Security owner | production with real data |
| Backup / restore rehearsal of the Neon branch; weekly verification (AU-16, ops) | Ops | **Phase 1 gate item — not done** |

## 5. Future-phase requirements preserved

Payroll (salary field writes, `payroll:prepare`/`payroll:approve` SoD), bank-change approval as its own request type, attendance/biometric receiver (`/iclock/*`, append-only `PunchLog`), SSO (PLT-010), and the P2 OTP channel keep the controls above as preconditions; none is weakened by Phase 1 decisions.
