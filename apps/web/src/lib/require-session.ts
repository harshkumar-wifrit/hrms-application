import { redirect } from "next/navigation";
import { JOINING_FORM_PATH, MFA_SETUP_PATH, Role, type Session } from "@hrms/shared";
import { getSession } from "./session";

const PRE_JOINING_PATHS = [JOINING_FORM_PATH, "/notifications"];

export type SessionGuardResult = { ok: true; session: Session } | { ok: false };

async function requireSession(nextPath: string): Promise<Session> {
  const session = await getSession();
  if (!session) {
    redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  }
  // A role that requires a second factor, and none set up yet: the API refuses everything but set-up (spec 32),
  // so every guarded page sends the person there instead of rendering a page that could only fail.
  if (session.user.mfa.enrollmentRequired) {
    redirect(MFA_SETUP_PATH);
  }
  // Spec 46: a joiner who has not joined (or whose joining HR has not confirmed) reaches only the joining form and
  // their notifications — the API refuses the rest with PRE_JOINING_RESTRICTED, so the page is never drawn.
  const joining = session.user.joining?.state;
  if (joining && joining !== "full" && !PRE_JOINING_PATHS.some((path) => nextPath === path || nextPath.startsWith(`${path}/`))) {
    redirect(JOINING_FORM_PATH);
  }
  return session;
}

/** Any authenticated tenant user — a platform_admin here is a wrong-guard-path bug, not a crash. */
export async function requireTenantSession(nextPath: string): Promise<SessionGuardResult> {
  const session = await requireSession(nextPath);
  return session.user.role === Role.PlatformAdmin ? { ok: false } : { ok: true, session };
}

/** Platform console — platform_admin only. A tenant user here sees the 403 state, not a crash. */
export async function requirePlatformSession(nextPath: string): Promise<SessionGuardResult> {
  const session = await requireSession(nextPath);
  return session.user.role === Role.PlatformAdmin ? { ok: true, session } : { ok: false };
}

/** No role restriction — used by legacy /ess and the employee dashboard. */
export async function requireAnySession(nextPath: string): Promise<Session> {
  return requireSession(nextPath);
}
