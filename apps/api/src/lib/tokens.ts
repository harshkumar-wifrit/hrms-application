import { createHash, randomBytes, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import type { Role } from "@hrms/shared";
import { env } from "./env.js";

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type AccessTokenPayload = {
  userId: string;
  tenantId: string | null;
  role: Role;
};

export const signAccessToken = (payload: AccessTokenPayload): string =>
  jwt.sign(payload, env.JWT_ACCESS_SECRET, { expiresIn: ACCESS_TOKEN_TTL_SECONDS });

export const verifyAccessToken = (token: string): AccessTokenPayload =>
  jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessTokenPayload;

export const generateRefreshToken = (): string => randomBytes(32).toString("hex");

export const hashRefreshToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export const generateFamilyId = (): string => randomUUID();
