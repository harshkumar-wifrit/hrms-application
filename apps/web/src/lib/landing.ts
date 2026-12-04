import { JOINING_FORM_PATH, Role, type Session } from "@hrms/shared";
import { reachesOthers } from "./access";

/** Where a signed-in person goes when no page was requested, including the restricted joining flow. */
export function defaultLanding(session: Session): string {
  if (session.user.role === Role.PlatformAdmin) return "/admin/tenants";
  if (session.user.joining && session.user.joining.state !== "full") return JOINING_FORM_PATH;
  return reachesOthers(session) ? "/dashboard" : "/employee";
}
