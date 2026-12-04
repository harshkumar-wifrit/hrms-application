// The app under test, served for real: `createApp()` on an ephemeral port, called with native fetch. No
// supertest — the guards (`withTenant`, `withPlatformAdmin`) are what is being tested, so requests go
// through the whole Express stack exactly as a browser's would.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../app.js";
import type { TestSession } from "./factories.js";

export type TestServer = { baseUrl: string; close: () => Promise<void> };

export const startTestServer = async (): Promise<TestServer> => {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        // fetch keeps connections alive, which would otherwise hold close() open.
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
};

export type ApiResponse<T = unknown> = {
  status: number;
  body: T;
  text: string;
  headers: Headers;
};

export type RequestInitLite = {
  body?: unknown;
  headers?: Record<string, string>;
  /** Overrides the session's cookie (e.g. to send an old token or a refresh cookie). */
  cookie?: string;
};

export type ApiClient = {
  request: <T = unknown>(method: string, path: string, init?: RequestInitLite) => Promise<ApiResponse<T>>;
  get: <T = unknown>(path: string, init?: RequestInitLite) => Promise<ApiResponse<T>>;
  post: <T = unknown>(path: string, body?: unknown, init?: RequestInitLite) => Promise<ApiResponse<T>>;
  patch: <T = unknown>(path: string, body?: unknown, init?: RequestInitLite) => Promise<ApiResponse<T>>;
  delete: <T = unknown>(path: string, init?: RequestInitLite) => Promise<ApiResponse<T>>;
};

export type ErrorBody = { error: { code: string; message: string; field?: string } };

/** `session` null/undefined means anonymous. */
export const createClient = (baseUrl: string, session?: TestSession | null): ApiClient => {
  const request = async <T = unknown>(method: string, path: string, init: RequestInitLite = {}): Promise<ApiResponse<T>> => {
    const headers: Record<string, string> = { ...init.headers };
    const cookie = init.cookie ?? session?.cookie;
    if (cookie) headers.cookie = cookie;
    if (init.body !== undefined) headers["content-type"] = "application/json";

    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text === "" ? null : JSON.parse(text);
    } catch {
      // Not JSON — leave the raw text.
    }
    return { status: response.status, body: body as T, text, headers: response.headers };
  };

  return {
    request,
    get: (path, init) => request("GET", path, init),
    post: (path, body, init) => request("POST", path, { ...init, body }),
    patch: (path, body, init) => request("PATCH", path, { ...init, body }),
    delete: (path, init) => request("DELETE", path, init),
  };
};

/** `Set-Cookie` values by cookie name (value only — flags are dropped). */
export const setCookieValues = (headers: Headers): Record<string, string> => {
  const values: Record<string, string> = {};
  for (const line of headers.getSetCookie()) {
    const [pair] = line.split(";");
    const index = pair!.indexOf("=");
    if (index > 0) values[pair!.slice(0, index).trim()] = pair!.slice(index + 1).trim();
  }
  return values;
};
