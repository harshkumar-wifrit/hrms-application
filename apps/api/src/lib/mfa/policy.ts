// Whether the roles PLT-002 names are actually held to a second factor. On everywhere that matters: `createApp()` sets it
// from `MFA_ENFORCEMENT`, which production refuses to turn off. A mutable object, like `rateLimits`, so the integration
// suite — which signs in as Super Admin hundreds of times — runs with it off and the spec 32 file turns it on.
export const mfaPolicy = { enforceRequired: true };

/**
 * Local development only: with `MFA_ENFORCEMENT=off` AND `NODE_ENV=development`, the second sign-in step is skipped for
 * EVERY account, including ones with a confirmed factor. Production and staging can never take this path — the env
 * schema refuses `off` in production, and any other NODE_ENV fails the check. Nothing else reads a request or a header.
 */
export const mfaChallengeBypassed = (config: { NODE_ENV: string; MFA_ENFORCEMENT: string }): boolean =>
  config.NODE_ENV === "development" && config.MFA_ENFORCEMENT === "off";
