// Request context (spec 28, PRD §13 audit logging / API principle 7): who and what a request is, so
// `writeAudit()` can stamp every audit row with the caller's IP, user agent, correlation id and source
// without a single caller passing them. Separate from the tenant context in tenant-scope.ts on purpose —
// that one is what row-level isolation hangs on and nothing here may ever decide which tenant's rows a query
// sees. `tenantId` and `userId` below are informational (for logs), set after the guards have verified them.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

export type AuditSourceValue = "web" | "api" | "job" | "device" | "system";

export type RequestContext = {
  tenantId?: string;
  userId?: string;
  /** The client's address — the proxy's own is never recorded (see `TRUST_PROXY_HOPS`). Null outside a request. */
  ip: string | null;
  userAgent: string | null;
  correlationId: string;
  source: AuditSourceValue;
};

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` with `context` as the current request context. */
export const runWithRequestContext = <T>(context: RequestContext, fn: () => T): T => storage.run(context, fn);

export const getRequestContext = (): RequestContext | undefined => storage.getStore();

/** Called by the guards once the token is verified, so later log lines can name the caller. */
export const setRequestIdentity = (identity: { tenantId?: string; userId?: string }): void => {
  const context = storage.getStore();
  if (!context) return;
  if (identity.tenantId) context.tenantId = identity.tenantId;
  if (identity.userId) context.userId = identity.userId;
};

/**
 * Background work (spec 30's jobs): a fresh context with `source: "job"` and no IP, so a change a worker makes
 * is never mistaken for a person's. Nest it inside `runWithTenantContext` for tenant work.
 */
export const runAsJob = <T>(fn: () => T, correlationId: string = randomUUID()): T =>
  storage.run({ ip: null, userAgent: null, correlationId, source: "job" }, fn);

/** A caller-supplied correlation id is kept only if it is a short, boring token — it ends up in logs and headers. */
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._-]{8,64}$/;

export const resolveCorrelationId = (inbound: string | undefined): string =>
  inbound && CORRELATION_ID_PATTERN.test(inbound) ? inbound : randomUUID();

const MAX_USER_AGENT_LENGTH = 512;

export const normalizeUserAgent = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, MAX_USER_AGENT_LENGTH) : null;
};
