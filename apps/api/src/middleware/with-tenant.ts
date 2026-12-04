import type { NextFunction, Request, RequestHandler, Response } from "express";
import { deriveModuleStatus, isModuleUsable, type ModuleCode, type Role, type SubStatus } from "@hrms/shared";
import { AppError } from "../lib/errors.js";
import { loadAccess } from "../lib/access/access.js";
import { can, widerScope, type Access, type Permission, type Scope } from "../lib/access/rbac.js";
import { assertTenantMfaSatisfied } from "../lib/mfa/enforcement.js";
import { isRestricted, joiningAccessFor, preJoiningRestricted, type JoiningAccess } from "../lib/onboarding/joining-access.js";
import { setRequestIdentity } from "../lib/request-context.js";
import { tagGuard } from "../lib/route-guard.js";
import { runWithTenantContext, tenantTransaction } from "../lib/tenant-scope.js";
import { resolveAccessTokenPayload } from "./require-auth.js";

declare global {
  namespace Express {
    interface Request {
      /**
       * `role` is the primary role — for display and landing only, it grants nothing. `scope` is the widest
       * scope the user's roles give the route's permission; `access` is everything they hold, for handlers
       * that need to narrow a query to what a scope actually reaches.
       */
      tenant?: { userId: string; tenantId: string; role: Role; scope: Scope; access: Access; joining?: JoiningAccess };
    }
  }
}

// `module` is omitted only for screens that belong to no module — Settings (spec 14) must keep working
// when every subscription has lapsed, since it is where the tenant admin sees that.
// `permission` takes a list for routes more than one grant should open (spec 26a: an Organization Admin
// reaches the users list through `role:assign`, not only `settings:manage`) — "any of", first match wins.
//
// `preJoining: "allow"` (spec 46) opens a route to a joiner who has not joined yet (or whose joining HR has not
// confirmed). Every other route refuses them with 403 `PRE_JOINING_RESTRICTED`, so a new route is closed to joiners
// unless it says otherwise. Only the joining form and the caller's own notifications say so.
type WithTenantOptions = { module?: ModuleCode; permission: Permission | Permission[]; preJoining?: "allow" };

// The gates themselves treat both as optional: `withTenantSession` below runs the same session and tenant checks
// with neither, for the few routes that only ever return the caller's own data.
type GateOptions = { module?: ModuleCode; permission?: Permission | Permission[]; preJoining?: "allow" };

/**
 * Four gates, in order, per project-overview.md §8: session → tenant (from the token only) →
 * module active → permission. A user whose roles require a second factor and who has none is refused before any of
 * that with 403 `MFA_ENROLLMENT_REQUIRED` (spec 32). Attaches `{ userId, tenantId, role, scope }` to the request and runs
 * the handler inside the tenant-scoping context so every query it makes is auto-filtered.
 *
 * The session gate also re-reads the user's row and their roles: the access token is a snapshot, so without
 * this a disabled user would keep working until it expired, and a role change would not apply until the
 * next refresh. The token's `role` carries no authority — what the user may do is the union of their
 * `UserRole` grants, read here on every request (spec 25). The tenant still comes from the token alone —
 * the row is only checked against it.
 */
export const withTenant = (handler: RequestHandler, options: WithTenantOptions): RequestHandler => {
  return tagGuard(
    (req: Request, res: Response, next: NextFunction) => runTenantGates(req, res, next, handler, options),
    { kind: "tenant", ...options },
  );
};

/**
 * For a route that only ever returns or changes the CALLER'S OWN data and so needs no permission of its own —
 * their notification inbox and preferences. Everything else is as strict as `withTenant`: a live session, the
 * tenant from the token only, a user who is not disabled, and the tenant context every query runs in. A platform
 * admin is refused (403). Never use it for a route that can read or touch anyone else's record.
 */
export const withTenantSession = (handler: RequestHandler, options: { preJoining?: "allow" } = {}): RequestHandler => {
  return tagGuard((req: Request, res: Response, next: NextFunction) => runTenantGates(req, res, next, handler, options), {
    kind: "tenant-session",
    ...options,
  });
};

const runTenantGates = async (
  req: Request,
  res: Response,
  next: NextFunction,
  handler: RequestHandler,
  { module, permission, preJoining }: GateOptions,
): Promise<void> => {
  try {
    const auth = resolveAccessTokenPayload(req);

    if (!auth.tenantId) {
      throw new AppError(403, "FORBIDDEN", "Platform Admin accounts cannot access tenant routes");
    }
    const tenantId = auth.tenantId;

    // Everything below runs inside the tenant context, gates included: the lookups go through the
    // tenant client (row-level security as `hrms_app`), so even the session check cannot see another
    // tenant's rows. One transaction sets the tenant once for both reads.
    await runWithTenantContext(tenantId, async () => {
      // The user's row is scoped to the token's tenant, so a user from another tenant is simply not
      // found. 401 (not 403) so the web client tries a refresh, which a disabled user's revoked tokens
      // fail — that is what sends them to /login.
      const { account, tenantModule, access, joining } = await tenantTransaction(async (tx) => {
        const row = await tx.user.findUnique({
          where: { id: auth.userId },
          select: { tenantId: true, role: true, status: true, employeeId: true },
        });
        const live = row && row.status !== "disabled";
        const moduleRow =
          live && module
            ? await tx.tenantModule.findUnique({ where: { tenantId_moduleCode: { tenantId, moduleCode: module } } })
            : null;
        const resolved = live ? await loadAccess(tx, { id: auth.userId, employeeId: row.employeeId }) : null;
        // A required second factor that is missing leaves a restricted session (spec 32): nothing but set-up answers.
        // Read from the same live role set as the access above, so a role granted a minute ago already applies.
        if (live) await assertTenantMfaSatisfied(tx, auth.userId);
        // Spec 46: a joiner who has not joined (or whose joining is unconfirmed or cancelled) reaches only the routes
        // that allow it. After MFA, so a joiner who must enrol a factor is told that first.
        const joiningState = live && row.employeeId ? await joiningAccessFor(tx, tenantId, row.employeeId) : undefined;
        if (joiningState && isRestricted(joiningState) && (preJoining !== "allow" || joiningState.state === "cancelled")) {
          throw preJoiningRestricted(joiningState);
        }
        return { account: row, tenantModule: moduleRow, access: resolved, joining: joiningState };
      });
      // The scoped lookup already hides another tenant's user; the explicit comparison keeps this gate
      // correct even if both walls were removed.
      if (!account || !access || account.status === "disabled" || account.tenantId !== tenantId) {
        throw new AppError(401, "UNAUTHORIZED", "Session expired");
      }
      const role = account.role as Role;

      if (module) {
        // Effective status, not the stored column: nothing flips `status` when `endsAt` passes, so a raw
        // check would keep an expired tenant's API open. Same helper as getSession, so UI and API agree.
        const effective = tenantModule
          ? deriveModuleStatus(
              { status: tenantModule.status as SubStatus, endsAt: tenantModule.endsAt, graceDays: tenantModule.graceDays },
              new Date(),
            )
          : null;

        if (!effective || !isModuleUsable(effective)) {
          throw new AppError(403, "MODULE_LOCKED", `The ${module} module is not active for this tenant`);
        }
      }

      // "Any of": the widest scope across whichever permissions the route lists reaches none only if
      // every one of them does.
      // A session-only route has no permission to check: the caller's own data is theirs whatever their roles.
      let scope: Scope = "self";
      if (permission !== undefined) {
        const permissions = Array.isArray(permission) ? permission : [permission];
        scope = permissions.reduce<Scope>((widest, p) => widerScope(widest, can(access, p)), "none");
        if (scope === "none") {
          throw new AppError(403, "FORBIDDEN", "You do not have permission to perform this action");
        }
      }

      req.auth = { ...auth, role };
      req.tenant = { userId: auth.userId, tenantId, role, scope, access, joining };
      setRequestIdentity({ tenantId, userId: auth.userId });

      await handler(req, res, next);
    });
  } catch (err) {
    next(err);
  }
};
