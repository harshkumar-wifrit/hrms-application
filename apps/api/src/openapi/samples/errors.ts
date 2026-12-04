// Error bodies for operation-specific error samples, in the exact shape `middleware/error-handler.ts` writes. The
// correlation id is the same illustrative value build.ts uses for the shared error components.
export const EXAMPLE_CORRELATION_ID = "corr-7f3a9c2e1b";

export const apiError = (code: string, message: string, extra: { field?: string; details?: Record<string, unknown> } = {}) => ({
  error: { code, message, ...extra, correlationId: EXAMPLE_CORRELATION_ID },
});
