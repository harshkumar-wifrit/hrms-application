# Auth Backend — JWT in httpOnly Cookies

## Overview

Express endpoints for sign-in, token refresh, sign-out and "who am I". Tokens live in httpOnly cookies; refresh tokens are stored hashed in the database so sessions can be revoked.

**Depends on:** 02

## Requirements

### Endpoints

| Method | Route | Does |
|---|---|---|
| `POST` | `/api/auth/login` | Verify email + password, issue both cookies |
| `POST` | `/api/auth/refresh` | Rotate refresh token, issue new access token |
| `POST` | `/api/auth/logout` | Revoke the refresh token family, clear cookies |
| `GET` | `/api/auth/me` | Return `{ user, tenant, enabledModules }` for the session |

### Tokens

- **Access:** JWT, ~15 min. Payload is exactly `{ userId, tenantId, role }` — nothing else, and nothing the client can influence
- **Refresh:** ~30 days, opaque random string
- Cookie flags: `httpOnly` · `Secure` · `SameSite=Lax` · `Domain` from `COOKIE_DOMAIN` env
- Refresh cookie scoped to `Path=/api/auth/refresh` so it isn't sent on every request

### Refresh token storage & rotation

- Store only the **hash** of the token in `RefreshToken`, never the raw value
- Every refresh issues a new token and revokes the old one, keeping the same `familyId`
- **Reuse detection:** if an already-revoked token is presented, revoke the entire family and force re-login. This is how a stolen token gets caught.
- Record `userAgent` and `ip` on each row

### Passwords & accounts

- bcrypt (cost 12) or argon2
- `User.status = invited` until first successful sign-in, then `active`
- `disabled` users cannot log in, and disabling a user revokes all their refresh tokens

### Hardening

- Rate limit `/api/auth/login` per IP and per email
- Identical response for "wrong password" and "no such user" — never reveal which
- Generic error messages; no stack traces in responses

## Notes

### Why httpOnly is non-negotiable

`withTenant()` (spec 05) reads `tenantId` from the verified token, which makes **token integrity the tenant boundary**. If JavaScript could read the token, one XSS would become a cross-tenant data breach.

The legacy HRMS put its access token in a cookie but its refresh token in `localStorage` — which cancels out the benefit entirely. Do not repeat that. (Guardrail 6.)

### Local development

`COOKIE_DOMAIN` is empty on localhost. In deployed environments both apps sit under one parent domain (`app.` and `api.`) so `SameSite=Lax` works — see decision D12.

### Out of scope

Password reset, invite emails, and the login UI. UI is spec 07.

## Testing

Use `curl -c/-b` with a cookie jar, or a REST client that keeps cookies.

1. `POST /api/auth/login` with correct credentials → 200, two `Set-Cookie` headers, both flagged `HttpOnly`
2. Decode the access token — payload has exactly `userId`, `tenantId`, `role`
3. `GET /api/auth/me` with the cookie → correct user, tenant and enabled modules
4. `POST /api/auth/refresh` → new cookies issued; old refresh token now marked revoked in the DB
5. **Reuse test:** call `/refresh` again with the *old* token → 401, and every row in that `familyId` is revoked
6. `POST /api/auth/logout` → cookies cleared, `/me` now 401
7. Wrong password and unknown email return the *same* status and message
8. Hammer `/login` — rate limit kicks in
9. Inspect `RefreshToken` rows — `tokenHash` is a hash, never a usable token
10. Set a user to `disabled` → login refused, existing sessions dead
11. `npm run build` passes
