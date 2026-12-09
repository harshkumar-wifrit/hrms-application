import { cache } from "react";
import { cookies } from "next/headers";
import type { Session } from "@hrms/shared";
import { env } from "./env";

// The only place the web app learns who is signed in — it forwards the browser's
// httpOnly session cookie to the API and never inspects the token itself.
export async function getSession(): Promise<Session | null> {
  const cookieHeader = (await cookies()).toString();
  if (!cookieHeader) return null;

  const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/api/auth/me`, {
    headers: { cookie: cookieHeader },
    cache: "no-store",
  });

  if (!res.ok) return null;
  return (await res.json()) as Session;
}

/**
 * Whether the signed-in employee may use web attendance now: module, permission (individual overrides included) and the
 * attendance policy's web-punch setting, all decided by the API on this request. It calls the light eligibility route,
 * which resolves the policy without reading punches or evaluating the day. `cache` shares one answer between the layout
 * and the page of a single request only — never across requests or users — so a policy or permission change applies on
 * the next page load. The API re-checks everything on every punch.
 */
export type WebAttendanceEligibility = { available: boolean; reason: "policy_not_configured" | null; webPunchEnabled: boolean };

/** The eligibility answer itself, so a page can tell "no policy yet" (show a message) from "not offered" (show nothing). */
export const webAttendanceEligibility = cache(async (): Promise<WebAttendanceEligibility | null> => {
  const cookieHeader = (await cookies()).toString();
  if (!cookieHeader) return null;
  try {
    const response = await fetch(`${env.NEXT_PUBLIC_API_URL}/api/attendance/me/eligibility`, { headers: { cookie: cookieHeader }, cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as WebAttendanceEligibility;
  } catch { return null; }
});

export const canUseWebAttendance = cache(async (): Promise<boolean> => (await webAttendanceEligibility())?.available === true);
