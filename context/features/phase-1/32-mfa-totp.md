# Multi-Factor Authentication (TOTP)

## Overview

Optional MFA for everyone and **mandatory** for the most privileged roles (PRD PLT-002: Super Admin and Payroll Admin). TOTP only; SMS/WhatsApp OTP waits for the messaging channel (NTF-004, P2).

**Implements:** PLT-002 (MFA part), PRD §13 "MFA for privileged roles and optional for all", NT-06 ("MFA change"), PLT notifications.
**Depends on:** 31, 27 (secrets are encrypted fields)

## Requirements

### Schema (migration `mfa`)

- `MfaFactor { id, userId, type 'totp', secret (encrypted, spec 27), confirmedAt?, lastUsedStep?, createdAt }` — one confirmed factor per user.
- `MfaRecoveryCode { id, userId, codeHash, usedAt? }` — 10 single-use codes, stored hashed.
- `User.mfaEnforcedAt?` is not needed: enforcement is derived from roles (below).

### Login flow

1. Password is correct and the user has a confirmed factor → respond `200 { mfaRequired: true }` and set a short-lived (5 min), httpOnly `mfa_challenge` cookie (payload `{ userId, purpose: "mfa" }`, signed with its own secret). **No session is issued yet.**
2. `POST /api/auth/mfa/verify { code }` (or `{ recoveryCode }`) → on success the normal access/refresh pair is issued and the challenge cookie cleared. Rate-limited per user and per IP; five wrong codes void the challenge. A TOTP step may be used **once** (`lastUsedStep`) to stop replay; ±1 step of clock drift allowed.
3. Audit `auth.mfa_verified` / `auth.mfa_failed`; using a recovery code notifies the user.

### Enrollment

- Settings → Security → "Set up authenticator": the server generates the secret, shows a QR + the manual key, the user enters a code to **confirm**; only then is the factor active and the recovery codes shown **once**. Nothing is stored as confirmed before the first valid code.
- **Disable / re-enrol** needs the current password **and** a valid code (or recovery code). Regenerating recovery codes invalidates the old set. Every MFA change audits (`mfa.enable|disable|reset`) and notifies the user (NT-06).

### Mandatory roles

- Roles flagged `requiresMfa` (default: tenant-side `super_admin`, `payroll_admin`, and the platform `platform_admin`) force enrolment: after the password step, a user without a factor gets a **restricted session** that can only reach the enrolment endpoints; every other route returns `403 MFA_ENROLLMENT_REQUIRED` and the web app redirects to the setup page. Enforcement reads the **live** role set (spec 25), so granting `payroll_admin` to an existing user takes effect on their next request.
- Tenants may mark additional roles as requiring MFA; they cannot un-require the mandatory ones.

### Admin reset

- A user locked out of MFA (lost device and codes) is reset by someone holding `settings:manage`/`role:manage`: removes the factor, revokes sessions, audits with a **required reason**, notifies the user. Platform admins are reset through the platform console. Cannot reset your own.

## Notes

- Library: a small, maintained TOTP implementation (e.g. `otplib`) pinned exact; do not hand-roll HMAC/base32.
- The challenge cookie is not a session and carries no tenant authority; `withTenant` ignores it.
- Out of scope: WebAuthn/passkeys, SMS OTP, trusted-device "remember me" (each is a later hardening decision).

## Testing

1. Enrol: wrong code leaves the factor unconfirmed; right code confirms and returns 10 recovery codes once
2. Login with a factor: password alone gives no session; correct code gives one; code reuse in the same step is refused; ±1 step drift accepted, ±2 not
3. Five wrong codes void the challenge; the cookie expires after 5 minutes
4. Recovery code works once, then fails; notifies the user
5. A `payroll_admin`/`super_admin`/`platform_admin` without a factor can reach only enrolment; after enrolling, normal access; granting `payroll_admin` to an existing user enforces it next request
6. Disable needs password + code; MFA changes audit and notify
7. Admin reset: reason required, sessions revoked, self-reset refused, cross-tenant user → 404
8. Secrets are stored encrypted and never logged or audited in plaintext
9. Works at 390px; QR has a text fallback; keyboard accessible
10. `npm run test`, `test:integration`, `lint`, `build` pass
