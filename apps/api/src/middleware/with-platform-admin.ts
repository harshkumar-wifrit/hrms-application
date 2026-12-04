import type { NextFunction, Request, RequestHandler, Response } from "express";
import { Role } from "@hrms/shared";
import { AppError } from "../lib/errors.js";
import { assertPlatformMfaSatisfied } from "../lib/mfa/enforcement.js";
import { setRequestIdentity } from "../lib/request-context.js";
import { tagGuard } from "../lib/route-guard.js";
import { resolveAccessTokenPayload } from "./require-auth.js";

/**
 * The separate guard for `/admin/*`. Requires `role === platform_admin` and, unlike `withTenant`,
 * never resolves or applies a tenantId — Platform Admin has no path into tenant HR data.
 */
export const withPlatformAdmin = (handler: RequestHandler): RequestHandler => {
  return tagGuard((req: Request, res: Response, next: NextFunction) => runPlatformAdminGate(req, res, next, handler), {
    kind: "platform",
  });
};

const runPlatformAdminGate = async (
  req: Request,
  res: Response,
  next: NextFunction,
  handler: RequestHandler,
): Promise<void> => {
  try {
    const auth = resolveAccessTokenPayload(req);

    if (auth.role !== Role.PlatformAdmin) {
      throw new AppError(403, "FORBIDDEN", "Platform Admin access required");
    }

    // A platform admin without a second factor has a restricted session (spec 32, PLT-002).
    await assertPlatformMfaSatisfied(auth.userId, auth.role);

    req.auth = auth;
    setRequestIdentity({ userId: auth.userId });
    await handler(req, res, next);
  } catch (err) {
    next(err);
  }
};
