// Regression: a sign-in must never leave a live session behind an error response. /api/auth/login used to write the
// auth cookies before building the sign-in summary, so a summary failure (the schema-drift 500 on a stale database)
// returned an error while the browser already held a working session. The summary is now built first.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createTenant, createUser, type TestTenant } from "../test-support/factories.js";
import { createClient, setCookieValues, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";

const control = vi.hoisted(() => ({ failNextSummary: false }));

// Only this file swaps the summary for a failing one, once, on demand. Everything else runs the real code.
vi.mock("../modules/auth/service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../modules/auth/service.js")>();
  return {
    ...actual,
    signInSummary: async (...args: Parameters<typeof actual.signInSummary>) => {
      if (control.failNextSummary) {
        control.failNextSummary = false;
        throw new Error("simulated sign-in summary failure");
      }
      return actual.signInSummary(...args);
    },
  };
});

const PASSWORD = "Correct-Horse-9";

describe("sign-in response ordering", () => {
  let server: TestServer;
  let anonymous: ApiClient;
  let tenant: TestTenant;

  beforeAll(async () => {
    server = await startTestServer();
    anonymous = createClient(server.baseUrl);
    tenant = await createTenant();
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("issues no session cookies when the sign-in summary fails", async () => {
    const { user } = await createUser(tenant, Role.Hr, { password: PASSWORD });

    control.failNextSummary = true;
    const response = await anonymous.post("/api/auth/login", { email: user.email, password: PASSWORD });

    expect(response.status).toBe(500);
    const cookies = setCookieValues(response.headers);
    expect(cookies.access_token).toBeUndefined();
    expect(cookies.refresh_token).toBeUndefined();
  });

  it("still issues both session cookies and the summary on a normal sign-in", async () => {
    const { user } = await createUser(tenant, Role.Employee, { password: PASSWORD });

    const response = await anonymous.post("/api/auth/login", { email: user.email, password: PASSWORD });

    expect(response.status, response.text).toBe(200);
    const cookies = setCookieValues(response.headers);
    expect(cookies.access_token).toBeTruthy();
    expect(cookies.refresh_token).toBeTruthy();
    expect(response.body).toMatchObject({ ok: true, mfaRequired: false });
  });
});
