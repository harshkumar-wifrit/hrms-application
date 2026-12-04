# Auth Hardening — Password Policy, Lockout, Sessions, Recovery, Invites

## Overview

Spec 04's auth is correct but minimal. The PRD makes the rest P0: strong passwords checked against breach lists, lockout, idle timeout, a visible/revocable session list, account recovery by single-use link, and (closing two open todos) invited users who can actually sign in. MFA is spec 32.

**Implements:** PLT-002 (password part), PLT-003, PLT-008, PRD §13 "Authentication" and "Session management", NT-05; closes `todos.md` items 8 (login email ambiguity) and 17 (invited users cannot sign in).
**Depends on:** 30

## Requirements

### Password policy

- Minimum **12 characters**; no composition theatre beyond that, but reject passwords equal to the email/name or on a small local deny-list.
- **Breached-password check** via the HIBP range API (k-anonymity: only a 5-char hash prefix leaves the server) behind a `BreachedPasswordChecker` adapter. **Decision to confirm:** if the service is unreachable, *fail open with a warning log* (default) or fail closed. Applied at set-password, change-password and reset — never at login.
- One shared Zod schema in `packages/shared` used by the form and the server.

### Lockout

- `User.failedLogins`, `lockedUntil`. **Five** consecutive failures lock the account for a configurable period (tenant setting, default 15 min); a success resets the counter. The lock is per user, so rate limits (spec 04) remain a separate layer.
- The response stays the generic "Invalid email or password" (no account enumeration). The **user is emailed** (NT-05 family: "account locked") and the event is audited (`auth.lockout`). A locked user can still use recovery.
- `auth.login`, `auth.login_failed` audit rows (spec 28 schema).

### Sessions (PLT-003)

- `RefreshToken` gains `lastUsedAt`. **Idle timeout** (tenant setting, default 30 min): a refresh presented after the idle window is refused and the family revoked. Because the access token is ~15 min the idle clock has ~15 min granularity — documented, acceptable.
- `GET /api/auth/sessions` lists the user's active sessions (device/browser from user agent, IP, last used, "this device"); `DELETE /api/auth/sessions/:id` and "sign out everywhere" revoke. An admin with `settings:manage` can revoke another user's sessions (audited).
- Disabling a user, deactivating, or changing their roles continues to kill sessions (spec 14); this spec adds the idle timeout and the list.
- Settings → Security page for the signed-in user: sessions + change password.

### Account recovery and invites (PLT-008)

- `PasswordResetToken { userId, tokenHash, purpose reset|invite, expiresAt, usedAt }` — hashed, single use, expiry (reset 1 h, invite 7 d). Issuing a new one invalidates older ones.
- `POST /api/auth/forgot-password` always answers 200 with the same text; if the account exists an email with the link is sent (spec 30; link, no secrets in the body). `POST /api/auth/reset-password` sets the password, revokes **all** sessions, audits `auth.password_reset`, and notifies the user and HR (PRD: "the user and HR are notified").
- **Invite flow:** inviting (spec 14) now creates an `invite` token and sends the email; the set-password page activates the account (`invited → active`). "Resend invite" in the Users tab becomes real (rate-limited, audited). The unusable placeholder password is kept until the user sets one.
- Pages: `/forgot-password`, `/reset-password?token=`, `/accept-invite?token=` using the auth layout from spec 07; messages never reveal whether an email exists.

### Login email ambiguity (todos item 8)

- `User.email` becomes **globally unique, case-insensitive** (migration checks for existing collisions first and aborts with a list if any). Invite and tenant creation validate against it. Rationale: login resolves the tenant from the email; per-tenant uniqueness made that ambiguous.

## Notes

- Platform Admin accounts get the same policy; MFA (spec 32) is mandatory for them.
- Re-enabling a disabled user (todos item 15) stays out of scope; it needs a decision on `active` vs `invited`.
- Tokens still never touch JS-readable storage; reset/invite tokens travel only in the emailed URL and the POST body.

## Testing

1. 11-char password rejected; 12-char accepted; a breached password rejected with the reason; checker down → follows the chosen policy and logs
2. Five bad logins lock the account; the sixth with the **right** password still fails generically; the user gets an email; after the lock period login works; a success resets the counter
3. Idle: refresh after the idle window → 401 and family revoked; within → rotates normally
4. Session list shows this device flagged; revoking another session kills it; "sign out everywhere" kills all
5. Forgot-password answers identically for a real and a fake email; the link works once, expires, and a second request invalidates the first
6. Reset revokes all sessions and notifies the user and HR; weak new password rejected
7. Invited user opens the link, sets a password, status becomes `active`, can sign in; expired link refused; resend invalidates the old link
8. Duplicate email across tenants is rejected on invite/create; migration aborts clearly if duplicates exist
9. No token or password appears in logs or audit diffs
10. `npm run test`, `test:integration`, `lint`, `build` pass
