import { JOINING_FORM_PATH, Role, type Session } from "@hrms/shared";
import { reachesOthers } from "./access";
import { isPreJoining, TENANT_NAV, visibleNavGroups } from "./nav-config";

/** Where a signed-in person goes when no page was requested, including the restricted joining flow. */
export function defaultLanding(session: Session): string {
  if (session.user.role === Role.PlatformAdmin) return "/admin/tenants";
  if (session.user.joining && session.user.joining.state !== "full") return JOINING_FORM_PATH;
  return reachesOthers(session) ? "/dashboard" : "/employee";
}

const PLATFORM_CONSOLE = "/admin";
const SIGNED_OUT_PAGES = ["/login", "/forgot-password", "/reset-password", "/accept-invite"];

const isUnder = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/**
 * Where to go straight after signing in. A `next` page (left by an expired session, a bookmark or another
 * account in this browser) is honoured only when the account that just signed in may open it; otherwise the
 * account's own landing page. Checked here once, for every role, against the same rules that draw the menu:
 * - only a same-origin path, compared after the browser's own URL parsing (so `/\host` cannot leave the site);
 * - the platform admin stays in the platform console, and no tenant user is sent into it;
 * - a tenant page that the menu would hide from this session (permission, module, joining state) is refused.
 * The page's own guard and the API still decide everything; this only stops a sign-in from landing on a refusal.
 */
export function landingAfterSignIn(session: Session, next: string | null): string {
  const fallback = defaultLanding(session);
  if (!next || !next.startsWith("/")) return fallback;

  const base = "http://landing.invalid";
  let url: URL;
  try {
    url = new URL(next, base);
  } catch {
    return fallback;
  }
  if (url.origin !== base) return fallback;

  const path = url.pathname;
  const target = `${path}${url.search}${url.hash}`;
  if (SIGNED_OUT_PAGES.some((page) => isUnder(path, page))) return fallback;

  if (session.user.role === Role.PlatformAdmin) return isUnder(path, PLATFORM_CONSOLE) ? target : fallback;
  if (isUnder(path, PLATFORM_CONSOLE)) return fallback;

  // Menu links, including those under a collapsible parent (spec 50). A `?tab=` link is compared by its path alone.
  const pathOf = (href: string | undefined): string | undefined => href?.split("?")[0];
  const linksOf = <T extends { href?: string; children?: T[] }>(items: T[]): T[] => items.flatMap((item) => [item, ...linksOf(item.children ?? [])]);

  // The most specific menu entry for this page (`/settings/notifications` before `/settings`), if it has one.
  const hrefs = linksOf(TENANT_NAV.flatMap((group) => group.items)).map((item) => pathOf(item.href)).filter((href): href is string => !!href && isUnder(path, href));
  const longest = hrefs.reduce<string | null>((best, href) => (best === null || href.length > best.length ? href : best), null);

  // A page with no menu entry (a record's detail page) is left to its own guard, except for a joiner not yet admitted,
  // who may reach only what their menu shows.
  if (longest === null) return isPreJoining(session) ? fallback : target;

  const visible = visibleNavGroups(TENANT_NAV, session).some((group) => linksOf(group.items).some((item) => pathOf(item.href) === longest));
  return visible ? target : fallback;
}
