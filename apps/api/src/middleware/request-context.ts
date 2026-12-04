import type { NextFunction, Request, RequestHandler, Response } from "express";
import {
  normalizeUserAgent,
  resolveCorrelationId,
  runWithRequestContext,
  type AuditSourceValue,
} from "../lib/request-context.js";

declare global {
  namespace Express {
    interface Request {
      /** Set by `correlationId()` for every request — read it here, not from the header, so a bad inbound value is already replaced. */
      correlationId?: string;
    }
  }
}

export const CORRELATION_ID_HEADER = "X-Correlation-Id";

/**
 * First middleware in the app: gives every request a correlation id and puts it on the response, success or
 * error (PRD API principle 7). Deliberately does not open the async context — the body parsers run after this,
 * and a stream callback they register would lose the context. `requestContext()` does that, after them.
 */
export const correlationId = (): RequestHandler => (req: Request, res: Response, next: NextFunction) => {
  const id = resolveCorrelationId(req.get(CORRELATION_ID_HEADER));
  req.correlationId = id;
  res.setHeader(CORRELATION_ID_HEADER, id);
  next();
};

/** `/iclock/*` is the biometric receiver (spec 16); everything else that reaches this app is the web client. */
const sourceFor = (path: string): AuditSourceValue => (path === "/iclock" || path.startsWith("/iclock/") ? "device" : "web");

/**
 * Opens the request context for everything downstream (guards, handlers, `writeAudit`). `req.ip` honours the
 * app's `trust proxy` setting, so behind Railway/Render it is the client's address, not the proxy's — see
 * `TRUST_PROXY_HOPS` in env.ts.
 */
export const requestContext = (): RequestHandler => (req: Request, _res: Response, next: NextFunction) => {
  runWithRequestContext(
    {
      ip: req.ip ?? null,
      userAgent: normalizeUserAgent(req.get("user-agent")),
      correlationId: req.correlationId ?? resolveCorrelationId(undefined),
      source: sourceFor(req.path),
    },
    next,
  );
};
