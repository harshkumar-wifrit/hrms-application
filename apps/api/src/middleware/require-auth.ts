import type { NextFunction, Request, Response } from "express";
import { AppError } from "../lib/errors.js";
import { ACCESS_TOKEN_COOKIE } from "../lib/cookies.js";
import { tagGuard } from "../lib/route-guard.js";
import { verifyAccessToken, type AccessTokenPayload } from "../lib/tokens.js";

declare global {
  namespace Express {
    interface Request {
      auth?: AccessTokenPayload;
    }
  }
}

export const resolveAccessTokenPayload = (req: Request): AccessTokenPayload => {
  const token = req.cookies?.[ACCESS_TOKEN_COOKIE] as string | undefined;
  if (!token) {
    throw new AppError(401, "UNAUTHORIZED", "Not signed in");
  }

  try {
    return verifyAccessToken(token);
  } catch {
    throw new AppError(401, "UNAUTHORIZED", "Session expired");
  }
};

export const requireAuth = tagGuard((req: Request, _res: Response, next: NextFunction): void => {
  try {
    req.auth = resolveAccessTokenPayload(req);
    next();
  } catch (err) {
    next(err);
  }
}, { kind: "session" });
