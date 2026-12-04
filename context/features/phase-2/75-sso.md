# Single Sign-On through OIDC or SAML (Optional)

## Overview

The PRD's integration catalogue lists the identity provider as an **optional Phase 2** integration (login assertions and group claims, trust and certificate rotation, "fall back to local login for admins if configured"), and §12 says optional integrations "follow customer demand". Build this only if spec 44 records that the pilot needs it. SSO replaces how a person proves who they are; it does not replace our sessions, our roles or our two-factor rules.

**Implements:** PLT-010 (P2), §12 integration catalogue row "Identity provider (SAML or OIDC)", §12 "credentials … stored only in a secrets manager and never shown in the UI after entry", §13 authentication row, PLT-002 (interaction with mandatory MFA).
**Depends on:** 31, 32, 27, 44 (SSO demand)

## Requirements

### Configuration (Settings → Security → Single sign-on, `settings:manage`)

- **OIDC first** (issuer discovery, client id, client secret); **SAML 2.0** only if the pilot's provider requires it (metadata, signing certificates). Secrets are encrypted (spec 27 keys) and never returned after entry.
- Certificate rotation: a current and a next certificate are both accepted during rotation; the screen shows each certificate's expiry; a login refused for a certificate error raises NT-24.
- Email domains claimed by the tenant route the login page to its provider.

### Login

- Redirect → assertion verified (signature, issuer, audience, state/nonce or InResponseTo, clock skew) → **match an existing active user by verified email in that tenant** → our normal session (spec 04/31 cookies; the token payload is unchanged). No accounts are created from SSO: users come from HR records.
- No match, or a `disabled` user → refused with a neutral message. Audited: `auth.sso_login`, `auth.sso_failed` (with the reason, no assertion contents).
- **"SSO required"** tenant option: password login refused except for the accounts on an admin **fallback list** (§12).

### Two-factor and roles

- Holders of roles with mandatory MFA (spec 32) still complete TOTP after SSO, unless the tenant marks its provider as MFA-enforcing **and** the assertion carries an MFA claim (`amr` / AuthnContext) — *confirm with Aditya*.
- **Group claims are recorded on the login audit row only; they do not grant roles.** Role changes stay audited admin actions (PRD §7 rule 6; "nobody can raise their own permissions") — *confirm with Aditya*.

## Notes

- Platform admins keep password + TOTP; SSO is tenant-side only.

## Testing

1. OIDC login for an existing user → session issued, `auth.sso_login` audited
2. A tampered signature, wrong audience, replayed state or expired assertion → refused and audited
3. Unknown email or disabled user → refused with the neutral message
4. "SSO required": password login refused, except for a fallback-list admin
5. A Super Admin logging in by SSO still gets the TOTP challenge unless the provider is marked MFA-enforcing and the claim is present
6. Group claims change no role
7. The client secret is never in any response; a certificate error raises NT-24
8. `npm run test`, `test:integration`, `lint`, `build` pass
