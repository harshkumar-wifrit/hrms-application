import { once } from "node:events";
import { Router, type Request, type RequestHandler, type Response } from "express";
import type { ZodType } from "zod";
import {
  assignRoleSchema,
  changeUserRoleSchema,
  cloneRoleSchema,
  confirmAccessSchema,
  inviteUserSchema,
  mfaResetSchema,
  overrideReviewSchema,
  policyCancelSchema,
  policyDraftEditSchema,
  policyDraftSchema,
  policyDeactivateSchema,
  policyEndImpactQuerySchema,
  policyPreviewSchema,
  policyReplaceSchema,
  resetUserPermissionsSchema,
  revokeRoleSchema,
  saveUserPermissionsSchema,
  setRoleMfaSchema,
  roleStatusChangeSchema,
  securityPolicySchema,
  settingsAuditQuerySchema,
  updateCompanySchema,
  updateRoleGrantsSchema,
  employeeGroupAssignmentSchema,
  employeeGroupCreateSchema,
  employeeGroupEmployeeQuerySchema,
  employeeGroupMemberEndSchema,
  employeeGroupStatusSchema,
  employeeGroupUpdateSchema,
  type AccessReviewResponse,
  type RolesMatrixResponse,
} from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { hasPermission } from "../../lib/access/rbac.js";
import { getPolicyType } from "../../lib/policy/registry.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { withTenant } from "../../middleware/with-tenant.js";
import * as accessReviewService from "./access-review-service.js";
import * as auditExport from "./audit-export.js";
import * as auditService from "./audit-service.js";
import * as companyService from "./company-service.js";
import * as mfaAdminService from "./mfa-admin-service.js";
import type { RevalidationReport } from "./override-revalidation.js";
import * as policyService from "./policy-service.js";
import { policyEndImpact } from "./end-impact.js";
import * as employeeGroupService from "../employee-groups/service.js";
import * as leaveTypes from "./leave-types-service.js";
import * as roleService from "./role-service.js";
import * as securityService from "./security-service.js";
import * as subscriptionService from "./subscription-service.js";
import * as userPermissionService from "./user-permission-service.js";
import * as userService from "./user-service.js";

export const settingsRouter = Router();

// Settings belongs to no module, so a tenant whose subscriptions have all lapsed can still reach it.
// Every handler runs behind withTenant, which resolved the tenant from the verified token only —
// nothing here reads a tenantId from the URL, body or query.
const guard = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "settings:manage" });

const context = (req: Request) => ({ tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId });
const employeeGroupGuard = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "policy:configure" });

const parseBody = <T>(schema: ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

// Company -------------------------------------------------------------------------------------

settingsRouter.get(
  "/company",
  guard(async (req, res) => {
    res.status(200).json({ company: await companyService.getCompany(req.tenant!.tenantId) });
  }),
);

settingsRouter.patch(
  "/company",
  guard(async (req, res) => {
    const company = await companyService.updateCompany(parseBody(updateCompanySchema, req.body), context(req));
    res.status(200).json({ company });
  }),
);

// Users ---------------------------------------------------------------------------------------

// An Organization Admin assigns roles (`role:assign`) but doesn't manage the company (`settings:manage`),
// so the people they assign roles to must still be listable — "any of" (spec 26a). Every other users
// route (writes, employee-options) stays `settings:manage` only.
settingsRouter.get(
  "/users",
  withTenant(
    async (req, res) => {
      res.status(200).json({ items: await userService.listUsers(req.tenant!.userId) });
    },
    { permission: ["settings:manage", "role:assign"] },
  ),
);

// Registered before `/users/:id/...` so "employee-options" is never read as an id.
settingsRouter.get(
  "/users/employee-options",
  guard(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 100) : "";
    res.status(200).json({ items: await userService.searchLinkableEmployees(q) });
  }),
);

settingsRouter.post(
  "/users",
  guard(async (req, res) => {
    const item = await userService.inviteUser(parseBody(inviteUserSchema, req.body), context(req));
    res.status(201).json({ item });
  }),
);

settingsRouter.patch(
  "/users/:id/role",
  guard(async (req, res) => {
    const report: RevalidationReport = { revokedOverrides: [] };
    const item = await userService.changeUserRole(String(req.params.id), parseBody(changeUserRoleSchema, req.body), context(req), report);
    res.status(200).json({ item, revokedOverrides: report.revokedOverrides });
  }),
);

settingsRouter.post(
  "/users/:id/disable",
  guard(async (req, res) => {
    const item = await userService.disableUser(String(req.params.id), context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.post(
  "/users/:id/resend-invite",
  guard(async (req, res) => {
    const item = await userService.resendInvite(String(req.params.id), context(req));
    res.status(200).json({ item });
  }),
);

// Resets a locked-out person's second factor (spec 32). Settings managers and role managers (`settings:manage` or
// `role:manage`); never your own account. A reason is required and kept on the audit row.
settingsRouter.post(
  "/users/:id/mfa/reset",
  withTenant(
    async (req, res) => {
      await mfaAdminService.resetUserMfa(String(req.params.id), parseBody(mfaResetSchema, req.body), context(req));
      res.status(200).json({ ok: true });
    },
    { permission: ["settings:manage", "role:manage"] },
  ),
);

settingsRouter.delete(
  "/users/:id/sessions",
  guard(async (req, res) => {
    const result = await userService.revokeUserSessions(String(req.params.id), context(req));
    res.status(200).json(result);
  }),
);

// Security policy -----------------------------------------------------------------------------

settingsRouter.get(
  "/security-policy",
  guard(async (req, res) => {
    res.status(200).json({ policy: await securityService.getSecurityPolicy(req.tenant!.tenantId) });
  }),
);

settingsRouter.put(
  "/security-policy",
  guard(async (req, res) => {
    const policy = await securityService.updateSecurityPolicy(parseBody(securityPolicySchema, req.body), context(req));
    res.status(200).json({ policy });
  }),
);

// Roles & permissions -------------------------------------------------------------------------
// Role administration has its own permissions, not `settings:manage`: who can edit the company profile and
// who can decide what everyone else may do are different questions (PRD §7). Editing what a role grants is
// `role:manage` (Super Admin); giving and taking roles is `role:assign` (Super Admin and Organization Admin).

const roleGuard = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "role:manage" });
const assignGuard = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "role:assign" });

settingsRouter.get(
  "/roles",
  roleGuard(async (_req, res) => {
    const body: RolesMatrixResponse = await roleService.listRolesMatrix();
    res.status(200).json(body);
  }),
);

// Registered before `/roles/:roleId/...` so "assignment-options" is never read as an id.
settingsRouter.get(
  "/roles/assignment-options",
  assignGuard(async (_req, res) => {
    res.status(200).json(await roleService.listAssignmentOptions());
  }),
);

settingsRouter.post(
  "/roles/:roleId/clone",
  roleGuard(async (req, res) => {
    const item = await roleService.cloneRole(String(req.params.roleId), parseBody(cloneRoleSchema, req.body), context(req));
    res.status(201).json({ item });
  }),
);

settingsRouter.patch(
  "/roles/:roleId/grants",
  roleGuard(async (req, res) => {
    const report: RevalidationReport = { revokedOverrides: [] };
    const item = await roleService.updateRoleGrants(String(req.params.roleId), parseBody(updateRoleGrantsSchema, req.body), context(req), report);
    res.status(200).json({ item, revokedOverrides: report.revokedOverrides });
  }),
);

// Require (or stop requiring) a second factor of a role's holders (spec 32). Super Admin, Payroll Admin and their copies cannot be switched off.
settingsRouter.patch(
  "/roles/:roleId/mfa",
  roleGuard(async (req, res) => {
    const item = await roleService.setRoleRequiresMfa(String(req.params.roleId), parseBody(setRoleMfaSchema, req.body), context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.post(
  "/roles/:roleId/deactivate",
  roleGuard(async (req, res) => {
    const item = await roleService.deactivateRole(String(req.params.roleId), parseBody(roleStatusChangeSchema, req.body), context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.post(
  "/roles/:roleId/reactivate",
  roleGuard(async (req, res) => {
    const item = await roleService.reactivateRole(String(req.params.roleId), parseBody(roleStatusChangeSchema, req.body), context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.post(
  "/users/:id/roles",
  assignGuard(async (req, res) => {
    const report: RevalidationReport = { revokedOverrides: [] };
    const item = await roleService.assignRole(String(req.params.id), parseBody(assignRoleSchema, req.body), context(req), report);
    res.status(201).json({ item, revokedOverrides: report.revokedOverrides });
  }),
);

// A POST rather than a DELETE: the reason travels in the body, and a body on DELETE is dropped by more
// proxies than anyone wants to discover in production.
settingsRouter.post(
  "/users/:id/roles/:userRoleId/revoke",
  assignGuard(async (req, res) => {
    const report: RevalidationReport = { revokedOverrides: [] };
    await roleService.revokeRole(String(req.params.id), String(req.params.userRoleId), parseBody(revokeRoleSchema, req.body), context(req), report);
    res.status(200).json({ ok: true, revokedOverrides: report.revokedOverrides });
  }),
);

// Individual user permissions (spec 78, RBAC-OVR-1) -------------------------------------------
// Administered with `role:manage` — no new key. Every write also re-reads the actor's authority inside the
// role-administration lock and refuses your own permissions, a protected administrator beyond your authority,
// an Allow beyond your own reach, and an ineligible key (see user-permission-service.ts).

settingsRouter.get(
  "/users/:id/permissions",
  roleGuard(async (req, res) => {
    res.status(200).json(await userPermissionService.getUserPermissions(String(req.params.id), context(req)));
  }),
);

settingsRouter.put(
  "/users/:id/permissions",
  roleGuard(async (req, res) => {
    const body = await userPermissionService.saveUserPermissions(String(req.params.id), parseBody(saveUserPermissionsSchema, req.body), context(req));
    res.status(200).json(body);
  }),
);

settingsRouter.post(
  "/users/:id/permissions/reset",
  roleGuard(async (req, res) => {
    const body = await userPermissionService.resetUserPermissions(String(req.params.id), parseBody(resetUserPermissionsSchema, req.body), context(req));
    res.status(200).json(body);
  }),
);

settingsRouter.get(
  "/users/:id/permissions/history",
  roleGuard(async (req, res) => {
    res.status(200).json(await userPermissionService.getUserPermissionHistory(String(req.params.id)));
  }),
);

// Access review (PRD §7 rule 7) ---------------------------------------------------------------

settingsRouter.get(
  "/access-review",
  roleGuard(async (_req, res) => {
    const body: AccessReviewResponse = await accessReviewService.listAccessReview();
    res.status(200).json(body);
  }),
);

// Individual overrides on the review (spec 78 §13). Four segments, so never read as `/access-review/:userRoleId/...`.
settingsRouter.post(
  "/access-review/overrides/:overrideId/confirm",
  roleGuard(async (req, res) => {
    await userPermissionService.confirmOverride(String(req.params.overrideId), parseBody(overrideReviewSchema, req.body), context(req));
    res.status(200).json({ ok: true });
  }),
);

settingsRouter.post(
  "/access-review/overrides/:overrideId/revoke",
  roleGuard(async (req, res) => {
    await userPermissionService.revokeOverride(String(req.params.overrideId), parseBody(overrideReviewSchema, req.body), context(req));
    res.status(200).json({ ok: true });
  }),
);

settingsRouter.post(
  "/access-review/:userRoleId/confirm",
  roleGuard(async (req, res) => {
    await accessReviewService.confirmAccess(String(req.params.userRoleId), parseBody(confirmAccessSchema, req.body), context(req));
    res.status(200).json({ ok: true });
  }),
);

settingsRouter.post(
  "/access-review/:userRoleId/revoke",
  roleGuard(async (req, res) => {
    const report: RevalidationReport = { revokedOverrides: [] };
    await accessReviewService.revokeAccess(String(req.params.userRoleId), parseBody(revokeRoleSchema, req.body), context(req), report);
    res.status(200).json({ ok: true, revokedOverrides: report.revokedOverrides });
  }),
);

// Policies (spec 33) -------------------------------------------------------------------------
// Versioned, effective-dated configuration (PLT-007). Its own permission: who may change how the company's rules
// read is neither `settings:manage` nor `role:manage`. Super Admin and HR Admin hold it.

const policyGuard = (handler: RequestHandler): RequestHandler => withTenant(async (req, res, next) => {
  if (!hasPermission(req.tenant!.access, "policy:configure")) {
    const type = req.params.type ? String(req.params.type) : req.params.id
      ? (await tenantPrisma.policyVersion.findUnique({ where: { id: String(req.params.id) }, select: { policyType: true } }))?.policyType
      : null;
    if (type !== null && type !== "leave_rules") throw new AppError(403, "FORBIDDEN", "You cannot manage this policy");
  }
  return handler(req, res, next);
}, { permission: ["policy:configure", "leave:policy"] });
const leaveGuard = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "leave:policy" });

settingsRouter.get("/leave-types", leaveGuard(async (req, res) => {
  res.status(200).json({ items: await leaveTypes.list(parseBody(leaveTypes.leaveTypeQuery, req.query)) });
}));
settingsRouter.get("/leave-document-types", leaveGuard(async (_req, res) => {
  res.status(200).json({ items: await tenantPrisma.documentType.findMany({ where: { status: "active", sensitiveGroup: null }, select: { id: true, name: true }, orderBy: { name: "asc" } }) });
}));
settingsRouter.post("/leave-types", leaveGuard(async (req, res) => {
  res.status(201).json({ item: await leaveTypes.create(parseBody(leaveTypes.leaveTypeInput, req.body), context(req)) });
}));
settingsRouter.patch("/leave-types/:id", leaveGuard(async (req, res) => {
  res.status(200).json({ item: await leaveTypes.update(String(req.params.id), parseBody(leaveTypes.leaveTypeEdit, req.body), context(req)) });
}));
settingsRouter.post("/leave-types/:id/activate", leaveGuard(async (req, res) => {
  res.status(200).json({ item: await leaveTypes.setStatus(String(req.params.id), "active", context(req)) });
}));
settingsRouter.post("/leave-types/:id/deactivate", leaveGuard(async (req, res) => {
  res.status(200).json({ item: await leaveTypes.setStatus(String(req.params.id), "inactive", context(req)) });
}));

const assertPublishPermission = async (req: Request, id: string): Promise<void> => {
  const version = await tenantPrisma.policyVersion.findUnique({ where: { id }, select: { policyType: true } });
  if (!version) throw new AppError(404, "NOT_FOUND", "Policy not found");
  const permission = getPolicyType(version.policyType)?.publishPermission ?? "policy:configure";
  if (!hasPermission(req.tenant!.access, permission)) throw new AppError(403, "FORBIDDEN", "You cannot publish this policy");
};

// Employee groups (spec 50) -------------------------------------------------------------------
settingsRouter.get("/employee-groups", employeeGroupGuard(async (req, res) => {
  res.status(200).json({ items: await employeeGroupService.listGroups(context(req)) });
}));

settingsRouter.get("/employee-groups/employee-options", employeeGroupGuard(async (req, res) => {
  res.status(200).json({ items: await employeeGroupService.searchEmployees(context(req), parseBody(employeeGroupEmployeeQuerySchema, req.query)) });
}));

settingsRouter.post("/employee-groups", employeeGroupGuard(async (req, res) => {
  res.status(201).json({ item: await employeeGroupService.createGroup(context(req), parseBody(employeeGroupCreateSchema, req.body)) });
}));

settingsRouter.patch("/employee-groups/:id", employeeGroupGuard(async (req, res) => {
  res.status(200).json({ item: await employeeGroupService.updateGroup(context(req), String(req.params.id), parseBody(employeeGroupUpdateSchema, req.body)) });
}));

settingsRouter.post("/employee-groups/:id/deactivate", employeeGroupGuard(async (req, res) => {
  const input = parseBody(employeeGroupStatusSchema, req.body);
  res.status(200).json({ item: await employeeGroupService.setGroupStatus(context(req), String(req.params.id), "inactive", input.changeReason) });
}));

settingsRouter.post("/employee-groups/:id/reactivate", employeeGroupGuard(async (req, res) => {
  const input = parseBody(employeeGroupStatusSchema, req.body);
  res.status(200).json({ item: await employeeGroupService.setGroupStatus(context(req), String(req.params.id), "active", input.changeReason) });
}));

settingsRouter.get("/employee-groups/:id/members", employeeGroupGuard(async (req, res) => {
  res.status(200).json({ items: await employeeGroupService.listGroupMembers(context(req), String(req.params.id)) });
}));

settingsRouter.get("/employee-groups/:id/history", employeeGroupGuard(async (req, res) => {
  res.status(200).json(await employeeGroupService.groupHistory(context(req), String(req.params.id)));
}));

settingsRouter.post("/employee-groups/:id/members", employeeGroupGuard(async (req, res) => {
  res.status(201).json(await employeeGroupService.assignEmployees(context(req), String(req.params.id), parseBody(employeeGroupAssignmentSchema, req.body)));
}));

settingsRouter.post("/employee-groups/:id/members/:membershipId/end", employeeGroupGuard(async (req, res) => {
  await employeeGroupService.endMembership(context(req), String(req.params.id), String(req.params.membershipId), parseBody(employeeGroupMemberEndSchema, req.body));
  res.status(200).json({ ok: true });
}));

settingsRouter.get(
  "/policies",
  policyGuard(async (req, res) => {
    const list = await policyService.listPolicies(context(req));
    res.status(200).json(hasPermission(req.tenant!.access, "policy:configure") ? list : { ...list, items: list.items.filter((item) => item.type === "leave_rules") });
  }),
);

// `versions/:id` routes have a different shape from `:type/...`, so neither can be read as the other.
settingsRouter.patch(
  "/policies/versions/:id",
  policyGuard(async (req, res) => {
    const item = await policyService.updateDraft(String(req.params.id), parseBody(policyDraftEditSchema, req.body), context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.delete(
  "/policies/versions/:id",
  policyGuard(async (req, res) => {
    await policyService.discardDraft(String(req.params.id), context(req));
    res.status(200).json({ ok: true });
  }),
);

settingsRouter.post(
  "/policies/versions/:id/publish",
  policyGuard(async (req, res) => {
    await assertPublishPermission(req, String(req.params.id));
    const item = await policyService.publishDraft(String(req.params.id), context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.post(
  "/policies/versions/:id/deactivate",
  policyGuard(async (req, res) => {
    const item = await policyService.deactivateVersion(String(req.params.id), parseBody(policyDeactivateSchema, req.body), context(req));
    res.status(200).json({ item });
  }),
);

// Read-only: what ending this version would leave uncovered. Writes nothing; the deactivate route re-checks the date.
settingsRouter.get(
  "/policies/versions/:id/end-impact",
  policyGuard(async (req, res) => {
    const query = parseBody(policyEndImpactQuerySchema, req.query);
    res.status(200).json(await policyEndImpact(String(req.params.id), query.effectiveFrom));
  }),
);

settingsRouter.post(
  "/policies/versions/:id/cancel",
  policyGuard(async (req, res) => {
    const item = await policyService.cancelVersion(String(req.params.id), parseBody(policyCancelSchema, req.body), context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.post(
  "/policies/versions/:id/replace",
  policyGuard(async (req, res) => {
    const input = parseBody(policyReplaceSchema, req.body);
    await assertPublishPermission(req, String(req.params.id));
    const item = await policyService.replaceVersion(String(req.params.id), input, context(req));
    res.status(200).json({ item });
  }),
);

settingsRouter.get(
  "/policies/:type",
  policyGuard(async (req, res) => {
    res.status(200).json(await policyService.getPolicy(String(req.params.type), context(req)));
  }),
);

settingsRouter.post(
  "/policies/:type/preview",
  policyGuard(async (req, res) => {
    res.status(200).json(await policyService.previewPolicy(String(req.params.type), parseBody(policyPreviewSchema, req.body), context(req)));
  }),
);

settingsRouter.post(
  "/policies/:type/drafts",
  policyGuard(async (req, res) => {
    const item = await policyService.createDraft(String(req.params.type), parseBody(policyDraftSchema, req.body), context(req));
    res.status(201).json({ item });
  }),
);

// Subscription (read-only) --------------------------------------------------------------------

settingsRouter.get(
  "/subscription",
  guard(async (req, res) => {
    res.status(200).json(await subscriptionService.getSubscription(req.tenant!.tenantId));
  }),
);

// Audit log -----------------------------------------------------------------------------------
// Its own permissions (spec 28): `audit:read` opens the tab and `audit:export` the CSV. The Auditor holds both
// and none of `settings:manage`, so this is the only part of Settings they can reach. Neither can be delegated
// (`lib/access/non-delegable.ts`).

const auditReadGuard = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "audit:read" });

settingsRouter.get(
  "/audit/options",
  auditReadGuard(async (_req, res) => {
    res.status(200).json(await auditService.getAuditOptions());
  }),
);

settingsRouter.get(
  "/audit",
  auditReadGuard(async (req, res) => {
    res
      .status(200)
      .json(await auditService.listSettingsAudit(settingsAuditQuerySchema.parse(req.query), req.tenant!.tenantId));
  }),
);

/** Writes one chunk, waiting for the socket to drain when it is full. False once the client has gone away. */
const writeChunk = async (res: Response, chunk: string): Promise<boolean> => {
  if (res.destroyed || res.writableEnded) return false;
  if (!res.write(chunk)) await once(res, "drain").catch(() => undefined);
  return !res.destroyed;
};

settingsRouter.get(
  "/audit/export",
  withTenant(
    async (req, res) => {
      // Everything that can fail (the row cap, the audit.export row) happens in here, before the status line is
      // sent, so a refusal is still a normal JSON error. After this point an error can only close the connection.
      const { fileName, chunks } = await auditExport.prepareAuditExport(settingsAuditQuerySchema.parse(req.query), context(req));

      res.status(200);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
      res.setHeader("Cache-Control", "no-store");

      for await (const chunk of chunks) {
        // A client that left mid-stream: leaving the loop returns the generator, which stops reading the database.
        if (!(await writeChunk(res, chunk))) break;
      }
      res.end();
    },
    { permission: "audit:export" },
  ),
);
