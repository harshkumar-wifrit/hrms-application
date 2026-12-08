/**
 * Whether a nav link is the page open now. A link with a `tab` query is current only while that tab is the one in the
 * address bar, so Shift Master and Roster highlight separately; a link without one is current on its path alone.
 * Pure and dependency-free, so the client nav and its tests share it.
 */
export function isNavLinkCurrent(href: string, pathname: string, search: string): boolean {
  const target = new URL(href, "http://nav.invalid");
  if (target.pathname !== pathname) return false;
  const tab = target.searchParams.get("tab");
  return tab === null || new URLSearchParams(search).get("tab") === tab;
}
