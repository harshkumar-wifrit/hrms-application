# Auth UI — Sign In, Session & Redirects

## Overview

The login page and the client-side session plumbing: role-based redirects after sign-in, silent token refresh, protected routes, and sign-out.

**Depends on:** 03, 04

## Requirements

### Sign In page (`/(auth)/login`)

Reference: `ui-prototype/login.html` — split layout, brand panel on the left, form on the right.

- Email and password fields, Zod-validated
- Inline field errors; a form-level error for bad credentials
- Loading state on submit, button disabled while pending
- No shell — no sidebar or topbar on this page
- No GSAP here (allowed only on landing, onboarding and dashboard entry)

### Post-login redirect

| Role | Lands on |
|---|---|
| `super_admin` | `/admin/tenants` |
| `employee` | `/ess` |
| everyone else | `/dashboard` |

`/ess` is not built in Increment 1 — render a simple placeholder page so the `employee` role has somewhere to land.

### Session handling

- Session comes from `GET /api/auth/me` — the app **never reads the token**, it can't
- All API calls send credentials (cookies) and use the configured API origin
- On a 401, attempt `/api/auth/refresh` once, then retry the original request
- If refresh fails, clear session state and redirect to `/login`
- Never loop: a failed refresh must not trigger another refresh

### Protected routes

- `(dashboard)` and `admin` route groups require a session
- Unauthenticated visitor → redirect to `/login`, preserving the intended destination
- A `super_admin` landing on a tenant route, or a tenant user on `/admin/*`, sees the 403 state from spec 03 rather than a crash

### Sign out

- Calls `POST /api/auth/logout`
- Clears session state and redirects to `/login`

## Notes

### No token ever touches client storage

There is no token in `localStorage`, `sessionStorage`, a JS variable, or a non-httpOnly cookie. The browser sends the cookie automatically; the app only ever knows *who* the user is, never their credential. (Guardrail 6.)

### Registration is not self-serve

There is no public sign-up. Tenants are created by Super Admin (spec 09) and users are invited by their Tenant Admin (spec 14). Do **not** build a register page.

### Password reset

Out of scope for Increment 1. Leave a "Forgot password?" link that is visibly disabled or absent — do not ship a dead link.

## Testing

1. Visit `/dashboard` signed out → redirected to `/login`
2. Submit an invalid email → inline validation error, no network call
3. Submit wrong credentials → form-level error, no redirect
4. Sign in as `hr` → lands on `/dashboard`
5. Sign in as `super_admin` → lands on `/admin/tenants`
6. Sign in as `employee` → lands on the `/ess` placeholder
7. Open DevTools → Application → confirm **no token** in localStorage, sessionStorage, or any readable cookie; the auth cookies show `HttpOnly` ✓
8. Wait for the access token to expire (or shorten it in dev), then act → request succeeds via silent refresh, no visible interruption
9. Delete the refresh cookie manually, then act → redirected to `/login`, no infinite refresh loop
10. Sign out → back at `/login`; pressing Back does not restore the session
11. As `hr`, navigate to `/admin/tenants` → 403 state renders, no crash
12. `npm run build` passes
