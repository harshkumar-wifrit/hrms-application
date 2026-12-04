import type { ErrorRequestHandler } from "express";
import { AppError } from "../lib/errors.js";

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  // A streamed response (the audit export) has already sent its status line; there is no JSON to send any more.
  // Express's default handler closes the connection, which is what tells the client the file is incomplete.
  if (res.headersSent) {
    next(err);
    return;
  }

  // Same id as the X-Correlation-Id header, so a support ticket quoting either finds the log lines and audit rows.
  const correlationId = req.correlationId;

  if (err instanceof AppError) {
    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.field ? { field: err.field } : {}),
        ...(err.details ? { details: err.details } : {}),
        ...(correlationId ? { correlationId } : {}),
      },
    });
    return;
  }

  console.error(correlationId ? `[${correlationId}]` : "", err);
  res.status(500).json({
    error: { code: "INTERNAL", message: "Something went wrong", ...(correlationId ? { correlationId } : {}) },
  });
};
