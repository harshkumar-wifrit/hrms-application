// Spec 43 "Serving": the three API_DOCS modes, the relaxed CSP on the docs routes only, and the default CSP everywhere else.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import cookieParser from "cookie-parser";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
  // createApp() reads it; pinned so a developer's own .env cannot change what this file asserts.
  process.env.API_DOCS = "open";
});

// A platform admin here has no row to look a second factor up in; that gate has its own tests (spec 32).
vi.mock("../lib/mfa/enforcement.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/mfa/enforcement.js")>()),
  assertPlatformMfaSatisfied: vi.fn(async () => undefined),
}));

import { createApp } from "../app.js";
import { errorHandler } from "../middleware/error-handler.js";
import { ACCESS_TOKEN_COOKIE } from "../lib/cookies.js";
import { signAccessToken } from "../lib/tokens.js";
import { Role } from "@hrms/shared";
import { createDocsRouter, DOCS_MOUNT, type ApiDocsMode } from "./docs-router.js";

type Running = { base: string; close: () => Promise<void> };

const listen = async (app: express.Express): Promise<Running> => {
  const server: Server = await new Promise((resolve) => {
    const started = app.listen(0, "127.0.0.1", () => resolve(started));
  });
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
};

const docsOnly = (mode: ApiDocsMode): express.Express => {
  const app = express();
  app.use(cookieParser());
  app.use(DOCS_MOUNT, createDocsRouter(mode));
  app.use(errorHandler);
  return app;
};

const cookieFor = (role: Role, tenantId: string | null): Record<string, string> => ({
  cookie: `${ACCESS_TOKEN_COOKIE}=${signAccessToken({ userId: "u1", tenantId, role })}`,
});

const running: Running[] = [];
const start = async (app: express.Express): Promise<string> => {
  const server = await listen(app);
  running.push(server);
  return server.base;
};
afterAll(async () => {
  await Promise.all(running.map((server) => server.close()));
});

describe("API_DOCS=off", () => {
  let base = "";
  beforeAll(async () => {
    base = await start(docsOnly("off"));
  });

  it.each(["/api/openapi.json", "/api/docs", "/api/docs/", "/api/docs/swagger-ui.css"])("%s is a 404, not a 403", async (path) => {
    const response = await fetch(`${base}${path}`, { redirect: "manual" });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
});

describe("API_DOCS=open", () => {
  let base = "";
  beforeAll(async () => {
    base = await start(docsOnly("open"));
  });

  it("serves the document without a session", async () => {
    const response = await fetch(`${base}/api/openapi.json`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(body.openapi).toBe("3.1.0");
    expect(Object.keys(body.paths).length).toBeGreaterThan(50);
  });

  it("sends /api/docs to /api/docs/ (Swagger UI links its assets relatively), keeping the query", async () => {
    const response = await fetch(`${base}/api/docs?a=1`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/api/docs/?a=1");
  });

  it("serves Swagger UI, pointed at the document, with its assets", async () => {
    const page = await fetch(`${base}/api/docs/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toMatch(/text\/html/);
    expect(await page.text()).toContain("swagger-ui");

    const init = await fetch(`${base}/api/docs/swagger-ui-init.js`);
    const initScript = await init.text();
    expect(initScript).toContain("/api/openapi.json");
    // Every module's group must be visible on first paint (see docs-router.ts), so the groups start collapsed.
    expect(initScript).toMatch(/"docExpansion":\s*"none"/);
    expect((await fetch(`${base}/api/docs/swagger-ui.css`)).status).toBe(200);
  });
});

describe("API_DOCS=admin", () => {
  let base = "";
  beforeAll(async () => {
    base = await start(docsOnly("admin"));
  });

  it.each(["/api/openapi.json", "/api/docs/"])("%s: anonymous 401, a tenant user 403, a platform admin 200", async (path) => {
    expect((await fetch(`${base}${path}`)).status).toBe(401);
    expect((await fetch(`${base}${path}`, { headers: cookieFor(Role.TenantAdmin, "t1") })).status).toBe(403);
    expect((await fetch(`${base}${path}`, { headers: cookieFor(Role.PlatformAdmin, null) })).status).toBe(200);
  });

  it("gates the UI's assets too, and the redirect", async () => {
    expect((await fetch(`${base}/api/docs/swagger-ui.css`)).status).toBe(401);
    expect((await fetch(`${base}/api/docs`, { redirect: "manual" })).status).toBe(401);
  });
});

describe("Content-Security-Policy", () => {
  let base = "";
  beforeAll(async () => {
    base = await start(createApp());
  });

  const policy = async (path: string): Promise<string> => (await fetch(`${base}${path}`)).headers.get("content-security-policy") ?? "";

  it("is relaxed on the docs routes", async () => {
    const csp = await policy("/api/docs/");
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("img-src 'self' data:");
  });

  it("keeps the default policy on every other route", async () => {
    for (const path of ["/health", "/api/auth/me", "/api/core-hr/employees"]) {
      const csp = await policy(path);
      // Helmet's default already lets styles be inline; what the docs routes add is inline *script*.
      expect(csp, path).toMatch(/script-src 'self'(;|$)/);
      expect(csp, path).not.toContain("script-src 'self' 'unsafe-inline'");
    }
  });

  it("does not list the docs among the product routes", async () => {
    const { API_MOUNTS } = await import("../app.js");
    expect(API_MOUNTS.map(([mount]) => mount).some((mount) => mount.includes("docs") || mount.includes("openapi"))).toBe(false);
  });
});
