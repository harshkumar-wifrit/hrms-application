import type { PasswordPolicyMode } from "@hrms/shared";

/**
 * The password policy the forms preview, matching the API's. `relaxed` only under `next dev` with
 * AUTH_RELAXED_PASSWORD_POLICY=true in apps/web/.env (next.config.ts inlines it); the API decides for itself from the
 * root .env and refuses the flag in production, so the form can never be laxer than the server in a real deployment.
 */
export const passwordPolicyMode: PasswordPolicyMode =
  process.env.NODE_ENV !== "production" && process.env.AUTH_RELAXED_PASSWORD_POLICY === "true" ? "relaxed" : "strict";
