// Sign-in, sessions and two-factor authentication (`/api/auth/*`). The API answers with httpOnly cookies, so no sample
// carries an access or refresh token: a successful sign-in body is the identity (`/me` minus permissions). Error variants are the exact
// messages auth/service.ts and auth/mfa-service.ts throw. A wrong password, an unknown email, a locked account and a
// disabled account all answer the SAME 401 body, so a caller cannot tell them apart — the samples say so.
import type { ResponseSample } from "../response-samples.js";
import { buildAccess, permissionsOf } from "../../lib/access/rbac.js";
import { getRoleTemplate, type RoleTemplateCode } from "../../lib/access/role-templates.js";
import { apiError } from "./errors.js";
import { cuid, ENABLED_MODULES, PEOPLE, PLATFORM_ADMINS, TENANT, type PersonKey } from "./world.js";

/** `/me`'s `permissions`, computed from the role template exactly as the API resolves it (union of grants, widest scope). */
const permissionsFor = (key: PersonKey): Record<string, string> => {
  const p = PEOPLE[key];
  const access = buildAccess({
    userId: p.userId,
    employeeId: p.employeeId,
    assignments: p.roleCodes.map((code) => ({
      roleStatus: "active" as const,
      grants: getRoleTemplate(code as RoleTemplateCode).grants,
      scopeEntityId: null,
      scopeBranchId: null,
      scopeDepartmentId: null,
    })),
  });
  return permissionsOf(access) as Record<string, string>;
};

const tenantSession = (key: PersonKey, mfa: { enrolled: boolean; required: boolean; enrollmentRequired: boolean }) => {
  const p = PEOPLE[key];
  return {
    user: {
      id: p.userId,
      name: p.name,
      email: p.email,
      role: p.primaryRole,
      status: "active",
      tenantId: TENANT.id,
      owner: false,
      employeeId: p.employeeId,
      employeeName: p.name,
      employeeCode: p.code,
      permissions: permissionsFor(key),
      mfa,
    },
    tenant: { id: TENANT.id, name: TENANT.name, slug: TENANT.slug, timezone: TENANT.timezone },
    enabledModules: [...ENABLED_MODULES],
  };
};

const NO_MFA = { enrolled: false, required: false, enrollmentRequired: false };

/** A sign-in's body: `/me`'s user without `permissions`, and the tenant — `/me` stays the place for permissions and modules. */
const signInSample = (key: PersonKey, mfa: typeof NO_MFA) => {
  const { user, tenant } = tenantSession(key, mfa);
  const { permissions: _permissions, ...identity } = user;
  return { ok: true, mfaRequired: false, user: identity, tenant };
};
const SAME_401 = apiError("UNAUTHORIZED", "Invalid email or password");
const RATE_LIMITED = apiError("TOO_MANY_REQUESTS", "Too many attempts. Try again later.");
const INVALID_LINK = apiError("VALIDATION_ERROR", "This link is invalid or has expired. Request a new one", { field: "token" });
const WEAK_PASSWORD = apiError("VALIDATION_ERROR", "Use at least 12 characters", { field: "password" });
const BREACHED_PASSWORD = apiError("VALIDATION_ERROR", "This password has appeared in a known data breach. Choose a different one", { field: "password" });

const setPasswordErrors = {
  400: {
    examples: {
      invalidLink: { summary: "The link is unknown, already used or expired (or the account is disabled)", value: INVALID_LINK },
      weakPassword: { summary: "The password is too short; the link is not spent", value: WEAK_PASSWORD },
      breachedPassword: { summary: "The password appears in a known breach; the link is not spent", value: BREACHED_PASSWORD },
    },
  },
};

export const AUTH_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "auth.login": {
    200: {
      examples: {
        signedIn: {
          summary: "Signed in (HR Admin): `access_token` and `refresh_token` httpOnly cookies are set; the body says who and which tenant. No token is in the body; permissions are in `GET /api/auth/me`",
          value: signInSample("priya", NO_MFA),
        },
        enrollmentRequired: {
          summary: "Signed in, but a role requires two-factor and none is set up: a restricted session — only `/api/auth/me` and `/api/auth/mfa/*` work until it is",
          value: signInSample("anita", { enrolled: false, required: true, enrollmentRequired: true }),
        },
        mfaRequired: {
          summary: "Password correct, second factor needed: only a 5-minute `mfa_challenge` cookie is set and nothing about the account is returned; finish with `POST /api/auth/mfa/verify`",
          value: { mfaRequired: true },
        },
      },
    },
    401: {
      examples: {
        invalidCredentials: { summary: "Wrong password, or no account with this email", value: SAME_401 },
        lockedAccount: { summary: "Locked after five failed sign-ins — the same body, even with the right password", value: SAME_401 },
        disabledAccount: { summary: "Disabled account — the same body, so the account's state is not revealed", value: SAME_401 },
      },
    },
    429: { examples: { rateLimited: { summary: "Too many attempts from this IP or for this email", value: RATE_LIMITED } } },
  },

  "auth.refresh": {
    200: { examples: { rotated: { summary: "Both cookies replaced; the presented refresh token is now spent", value: { ok: true } } } },
    401: {
      examples: {
        noCookie: { summary: "No refresh cookie, or one the server does not know", value: apiError("UNAUTHORIZED", "Invalid session") },
        reused: { summary: "An already-used refresh token: the whole session family is revoked", value: apiError("UNAUTHORIZED", "Invalid session") },
        idle: { summary: "Idle longer than the company's timeout", value: apiError("UNAUTHORIZED", "Session expired") },
      },
    },
  },

  "auth.logout": {
    200: { examples: { signedOut: { summary: "Refresh token revoked and both cookies cleared (also when nobody was signed in)", value: { ok: true } } } },
  },

  "auth.me": {
    200: {
      examples: {
        platformAdmin: {
          summary: "Platform Admin (`platform_admin`): no tenant, no tenant permissions, no modules; two-factor always required",
          value: {
            user: {
              id: PLATFORM_ADMINS.meera.id,
              name: PLATFORM_ADMINS.meera.name,
              email: PLATFORM_ADMINS.meera.email,
              role: "platform_admin",
              status: "active",
              tenantId: null,
              owner: false,
              employeeId: null,
              employeeName: null,
              employeeCode: null,
              permissions: {},
              mfa: { enrolled: true, required: true, enrollmentRequired: false },
            },
            tenant: null,
            enabledModules: [],
          },
        },
        superAdmin: {
          summary: "Tenant Super Admin (role `super_admin`, label `tenant_admin`): every tenant permission at `all`; two-factor mandatory and set up",
          value: tenantSession("anita", { enrolled: true, required: true, enrollmentRequired: false }),
        },
        superAdminWithoutFactor: {
          summary: "Super Admin who has not set up two-factor yet: restricted until enrolled (other routes answer 403 `MFA_ENROLLMENT_REQUIRED`)",
          value: tenantSession("anita", { enrolled: false, required: true, enrollmentRequired: true }),
        },
        hrAdmin: {
          summary: "HR Admin (`hr_admin`, label `hr`): the whole directory and HR policies; statutory IDs and medical, but no bank or salary grant",
          value: tenantSession("priya", NO_MFA),
        },
        manager: {
          summary: "Manager (`manager`): their team (the live reporting chain) only",
          value: tenantSession("rohan", NO_MFA),
        },
        employee: {
          summary: "Employee (`employee`): their own record, documents and self-service only",
          value: tenantSession("aarav", NO_MFA),
        },
        auditor: {
          summary: "Auditor (`auditor` + `employee`, label `employee`): reads and exports everything, changes nothing; protected field groups at `masked`. `employee:read-personal` shows `self` because the Employee role is wider than `masked` — other people's personal profile still comes back masked",
          value: tenantSession("kavya", NO_MFA),
        },
        financeExecutive: {
          summary: "Finance Executive (`finance_executive` + `employee`): `approval:act` at `all` is not a read grant — they see and decide only requests with a step routed to them; no directory access beyond their own record",
          value: tenantSession("vikram", NO_MFA),
        },
      },
    },
  },

  "auth.forgotPassword": {
    200: { examples: { accepted: { summary: "Always this body, whether or not the email has an account", value: { ok: true } } } },
  },
  "auth.resetPassword": {
    200: { examples: { passwordSet: { summary: "Password set; every session of the account ended and any lock cleared. Sign in again", value: { ok: true } } } },
    ...setPasswordErrors,
  },
  "auth.acceptInvite": {
    200: { examples: { activated: { summary: "First password chosen; the account is now `active`. Sign in with it", value: { ok: true } } } },
    ...setPasswordErrors,
  },
  "auth.changePassword": {
    200: { examples: { changed: { summary: "Changed; every other device is signed out, this one stays signed in", value: { ok: true } } } },
    400: {
      examples: {
        wrongCurrent: { summary: "The current password is wrong (400, not 401)", value: apiError("VALIDATION_ERROR", "Your current password is not correct", { field: "currentPassword" }) },
        unchanged: { summary: "The new password is the current one", value: apiError("VALIDATION_ERROR", "Choose a password different from your current one", { field: "newPassword" }) },
      },
    },
  },

  "auth.listSessions": {
    200: {
      example: {
        items: [
          { id: cuid("refresh:priya:chrome"), device: "Chrome on Windows", ip: "203.0.113.24", signedInAt: "2026-11-30T03:42:10.000Z", lastUsedAt: "2026-12-02T04:15:37.000Z", current: true },
          { id: cuid("refresh:priya:iphone"), device: "Safari on iPhone", ip: "198.51.100.7", signedInAt: "2026-11-24T13:03:55.000Z", lastUsedAt: "2026-12-01T15:40:02.000Z", current: false },
        ],
      },
    },
  },
  "auth.revokeAllSessions": {
    200: { examples: { revoked: { summary: "Every session revoked, this one included; cookies cleared", value: { ok: true } } } },
  },
  "auth.revokeSession": {
    200: {
      examples: {
        otherDevice: { summary: "Another of your devices was signed out", value: { ok: true, signedOut: false } },
        thisDevice: { summary: "The id was this device's own session: its cookies were cleared too", value: { ok: true, signedOut: true } },
      },
    },
  },

  "auth.mfaVerify": {
    200: {
      examples: {
        signedIn: {
          summary: "Code accepted (Tenant Super Admin): the session cookies are set, the challenge is spent, and the body says who signed in",
          value: signInSample("anita", { enrolled: true, required: true, enrollmentRequired: false }),
        },
      },
    },
    401: {
      examples: {
        wrongCode: { summary: "Wrong or reused code (counts toward the challenge's five tries and the account lock)", value: apiError("UNAUTHORIZED", "That code is not correct") },
        challengeExpired: { summary: "No `mfa_challenge` cookie, or it expired or was voided", value: apiError("UNAUTHORIZED", "Your sign-in expired. Enter your password again") },
      },
    },
    429: { examples: { rateLimited: { summary: "Too many codes tried", value: RATE_LIMITED } } },
  },
  "auth.mfaStatus": {
    200: {
      examples: {
        enrolled: { summary: "Factor on, required by the caller's roles, eight recovery codes left", value: { enrolled: true, confirmedAt: "2026-04-01T07:12:44.000Z", required: true, recoveryCodesRemaining: 8, canTurnOff: true } },
        notEnrolled: { summary: "No factor, and none required", value: { enrolled: false, confirmedAt: null, required: false, recoveryCodesRemaining: 0, canTurnOff: true } },
      },
    },
  },
  "auth.mfaSetup": {
    // The key is fictional (valid base32 spelling EXAMPLE…). The otpauth link is not reproduced: it would carry the key.
    200: {
      example: {
        secret: "EXAMPLE2BASE32KEY7QRS",
        otpauthUri: "example-otpauth-uri-for-the-key-above",
        qrDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAPgAAAD4CAYAAADfvbqQ…",
      },
    },
    409: { examples: { alreadyOn: { summary: "A factor is already on", value: apiError("CONFLICT", "Two-factor authentication is already on. Turn it off first to set it up again") } } },
  },
  "auth.mfaConfirm": {
    200: {
      example: {
        recoveryCodes: ["ab2cd-ef3gh", "jk4mn-pq5rs", "tu6vw-xy7za", "bc8de-fg9hj", "km2np-qr3st", "uv4wx-yz5ab", "cd6ef-gh7jk", "mn8pq-rs9tu", "vw2xy-za3bc", "de4fg-hj5km"],
      },
    },
    400: { examples: { wrongCode: { summary: "Wrong code: the factor stays unconfirmed", value: apiError("VALIDATION_ERROR", "That code is not correct. Check the code and try again", { field: "code" }) } } },
  },
  "auth.mfaDisable": {
    200: { examples: { turnedOff: { summary: "Factor and recovery codes removed; audited `mfa.disable`", value: { ok: true } } } },
  },
  "auth.mfaRegenerateRecoveryCodes": {
    200: {
      example: {
        recoveryCodes: ["fg6hj-km7np", "qr8st-uv9wx", "yz2ab-cd3ef", "gh4jk-mn5pq", "rs6tu-vw7xy", "za8bc-de9fg", "hj2km-np3qr", "st4uv-wx5yz", "ab6cd-ef7gh", "jk8mn-pq9rs"],
      },
    },
  },
};
