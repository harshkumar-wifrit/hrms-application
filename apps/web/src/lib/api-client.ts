import { JOINING_FORM_PATH, MFA_ENROLLMENT_REQUIRED, MFA_SETUP_PATH, PRE_JOINING_RESTRICTED } from "@hrms/shared";
import { env } from "./env";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Set on field-level validation errors: the request field the message is about. */
  readonly field?: string;
  /** Structured data the caller acts on, e.g. the masked matches of a `DUPLICATE_SUSPECTED`. */
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, field?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.details = details;
  }
}

type ApiClientOptions = Omit<RequestInit, "body"> & {
  body?: unknown;
  rawBody?: BodyInit;
  /** Skip the 401-refresh-and-retry dance — used for the login/logout calls themselves. */
  skipAuthRetry?: boolean;
};

type ErrorPayload = { error?: { code?: string; message?: string; field?: string; details?: Record<string, unknown> } };

let refreshInFlight: Promise<boolean> | null = null;

// Coalesces concurrent refresh attempts into one request so two calls that both hit
// a 401 at the same time don't race to rotate the (single-use) refresh token twice.
function refreshSession(): Promise<boolean> {
  refreshInFlight ??= fetch(`${env.NEXT_PUBLIC_API_URL}/api/auth/refresh`, {
    method: "POST",
    credentials: "include",
  })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null;
    });

  return refreshInFlight;
}

// One request with the shared 401 handling: refresh once and retry, and if the session cannot be recovered
// send the browser to /login. Returns the raw Response for the caller to read as JSON or as a file.
async function send(path: string, options: ApiClientOptions, isRetry: boolean): Promise<Response> {
  const res = await fetch(`${env.NEXT_PUBLIC_API_URL}${path}`, {
    ...options,
    credentials: "include",
    headers: {
      ...(options.body !== undefined && options.rawBody === undefined ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
    body: options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
  });

  if (res.status === 401 && !isRetry && !options.skipAuthRetry) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return send(path, options, true);
    }
    // Refresh failed — the session is unrecoverable from here, so bounce back to
    // sign-in rather than leaving the caller to interpret a bare 401. A hard
    // navigation (not router.push) so the stale, now-unauthenticated page isn't
    // left sitting in the client router cache.
    if (typeof window !== "undefined") {
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    }
  }

  // The account's roles require a second factor and none is set up (spec 32): every route but set-up refuses it, so
  // the only useful place to send the browser is the set-up page.
  if (res.status === 403 && typeof window !== "undefined" && window.location.pathname !== MFA_SETUP_PATH) {
    const payload = (await res.clone().json().catch(() => null)) as ErrorPayload | null;
    if (payload?.error?.code === MFA_ENROLLMENT_REQUIRED) {
      window.location.assign(MFA_SETUP_PATH);
    }
    // Spec 46: a joiner who has not joined yet can use only the joining form.
    if (payload?.error?.code === PRE_JOINING_RESTRICTED && window.location.pathname !== JOINING_FORM_PATH) {
      window.location.assign(JOINING_FORM_PATH);
    }
  }

  return res;
}

function errorFrom(res: Response, payload: ErrorPayload | null): ApiError {
  return new ApiError(
    res.status,
    payload?.error?.code ?? "UNKNOWN",
    payload?.error?.message ?? "Something went wrong",
    payload?.error?.field,
    payload?.error?.details,
  );
}

async function request<T>(path: string, options: ApiClientOptions): Promise<T> {
  const res = await send(path, options, false);

  if (res.status === 204) {
    return null as T;
  }

  const payload = (await res.json().catch(() => null)) as (ErrorPayload & T) | null;

  if (!res.ok) {
    throw errorFrom(res, payload);
  }

  return payload as T;
}

export function apiClient<T>(path: string, options: ApiClientOptions = {}): Promise<T> {
  return request<T>(path, options);
}

export function apiUploadCsv<T>(path: string, file: File): Promise<T> {
  return request<T>(path, {
    method: "POST",
    rawBody: file,
    headers: { "Content-Type": "text/csv", "X-File-Name": file.name },
  });
}

/**
 * GET a file (a CSV export): the same refresh-on-401 and error handling as `apiClient`, but the body comes back
 * as a Blob plus the file name the server chose. A refusal (a row cap, a missing permission) is still the JSON
 * error body, thrown as an `ApiError` so the caller can show its message.
 */
export async function apiDownload(path: string): Promise<{ blob: Blob; fileName: string }> {
  const res = await send(path, {}, false);

  if (!res.ok) {
    throw errorFrom(res, (await res.json().catch(() => null)) as ErrorPayload | null);
  }

  const disposition = res.headers.get("Content-Disposition") ?? "";
  const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "download";
  return { blob: await res.blob(), fileName };
}

/**
 * PUT a file to the upload link the API issued (spec 36). The link is the store's, not the API's — a presigned bucket
 * URL, or the API's own signed local link in development — so no cookie goes with it: the signature is the authority.
 * An XMLHttpRequest rather than fetch, because only it reports upload progress. Rejects with a message for the person.
 */
export function uploadToStorage(
  target: { method: "PUT"; url: string; headers: Record<string, string> },
  file: Blob,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(target.method, target.url);
    xhr.withCredentials = false;
    for (const [name, value] of Object.entries(target.headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(xhr.status === 403 ? "The upload link has expired. Try again." : "The upload didn't finish. Try again."));
    };
    xhr.onerror = () => reject(new Error("The upload didn't finish — check your connection and try again."));
    xhr.send(file);
  });
}
