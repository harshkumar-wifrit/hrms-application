import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiClient } from "./api-client";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("apiClient", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns parsed JSON on success", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const result = await apiClient<{ ok: boolean }>("/api/auth/me");

    expect(result).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refreshes once and retries the original request after a 401", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "Session expired" } }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true })) // POST /api/auth/refresh
      .mockResolvedValueOnce(jsonResponse(200, { ok: true })); // retried original request

    const result = await apiClient<{ ok: boolean }>("/api/auth/me");

    expect(result).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe("http://localhost:4000/api/auth/refresh");
  });

  it("redirects to /login and does not loop when refresh also fails", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "Session expired" } }))
      .mockResolvedValueOnce(jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "Invalid session" } }));
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });

    await expect(apiClient("/api/auth/me")).rejects.toMatchObject(
      new ApiError(401, "UNAUTHORIZED", "Session expired")
    );
    // Exactly one refresh attempt — never a second, and never a further retry of /me.
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/login");
  });

  it("skips the refresh dance entirely when skipAuthRetry is set", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(401, { error: { code: "UNAUTHORIZED", message: "Invalid email or password" } })
    );

    await expect(
      apiClient("/api/auth/login", { method: "POST", body: { email: "a@b.com", password: "x" }, skipAuthRetry: true })
    ).rejects.toMatchObject(new ApiError(401, "UNAUTHORIZED", "Invalid email or password"));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  describe("a required second factor that is not set up yet (spec 32)", () => {
    const refused = () => jsonResponse(403, { error: { code: "MFA_ENROLLMENT_REQUIRED", message: "Set up two-factor authentication to continue" } });

    it("sends the browser to the set-up page and still throws the error to the caller", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(refused());
      const assign = vi.fn();
      vi.stubGlobal("window", { location: { assign, pathname: "/settings" } });

      await expect(apiClient("/api/settings/company")).rejects.toMatchObject({ status: 403, code: "MFA_ENROLLMENT_REQUIRED" });
      expect(assign).toHaveBeenCalledWith("/mfa-setup");
    });

    it("does not loop when it is already on the set-up page", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(refused());
      const assign = vi.fn();
      vi.stubGlobal("window", { location: { assign, pathname: "/mfa-setup" } });

      await expect(apiClient("/api/settings/company")).rejects.toMatchObject({ code: "MFA_ENROLLMENT_REQUIRED" });
      expect(assign).not.toHaveBeenCalled();
    });

    it("leaves an ordinary 403 alone", async () => {
      vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(403, { error: { code: "FORBIDDEN", message: "No" } }));
      const assign = vi.fn();
      vi.stubGlobal("window", { location: { assign, pathname: "/settings" } });

      await expect(apiClient("/api/settings/company")).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(assign).not.toHaveBeenCalled();
    });
  });
});
