import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { Role } from "@hrms/shared";

const { verifyAccessToken } = vi.hoisted(() => ({ verifyAccessToken: vi.fn() }));
vi.mock("../lib/cookies.js", () => ({ ACCESS_TOKEN_COOKIE: "access_token" }));
vi.mock("../lib/tokens.js", () => ({ verifyAccessToken }));
// The second-factor gate has its own tests (spec 32); here it is satisfied.
vi.mock("../lib/mfa/enforcement.js", () => ({ assertPlatformMfaSatisfied: vi.fn(async () => undefined) }));

import { withPlatformAdmin } from "./with-platform-admin.js";

const makeReq = (): Request => ({ cookies: { access_token: "token" } }) as unknown as Request;
const makeRes = (): Response => ({}) as unknown as Response;

describe("withPlatformAdmin", () => {
  beforeEach(() => {
    verifyAccessToken.mockReset();
  });

  it("401s when there is no valid session", async () => {
    verifyAccessToken.mockImplementation(() => {
      throw new Error("bad token");
    });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;

    await withPlatformAdmin(handler)(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
  });

  it.each([Role.TenantAdmin, Role.Hr, Role.Manager, Role.Employee])("403s a %s — not platform_admin", async (role) => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;

    await withPlatformAdmin(handler)(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ status: 403, code: "FORBIDDEN", message: expect.stringMatching(/platform admin/i) }),
    );
  });

  it("runs the handler for platform_admin without ever resolving a tenant context", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: null, role: Role.PlatformAdmin });

    let capturedAuth: unknown;
    let capturedTenant: unknown;
    const handler = vi.fn((req: Request) => {
      capturedAuth = req.auth;
      capturedTenant = req.tenant;
    });
    const next = vi.fn() as unknown as NextFunction;

    await withPlatformAdmin(handler)(makeReq(), makeRes(), next);

    expect(next).not.toHaveBeenCalled();
    expect(capturedAuth).toEqual({ userId: "u1", tenantId: null, role: Role.PlatformAdmin });
    expect(capturedTenant).toBeUndefined();
  });
});
