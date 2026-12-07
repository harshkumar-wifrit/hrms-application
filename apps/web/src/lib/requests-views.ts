import type { SessionUser } from "@hrms/shared";

/** The tabs of `/requests`: the approval inbox, the caller's own requests, and the inbox's decided steps. */
export type RequestsView = "waiting" | "mine" | "history";

export type RequestsPageMode = {
  /** Personal request features: "Request a profile change", the phone form, "My requests". */
  selfService: boolean;
  views: readonly RequestsView[];
  labels: Record<RequestsView, string>;
};

const LABELS: Record<RequestsView, string> = { waiting: "Waiting on me", mine: "My requests", history: "Request history" };
const OWNER_LABELS: Record<RequestsView, string> = { ...LABELS, waiting: "Pending approvals" };

/**
 * What `/requests` offers this login. The organization owner (decision OWN-1, read from the verified `owner` flag of
 * `/me`, never from the role) is not an employee, so they get the approval inbox only — pending and decided — and no
 * personal request features, even where an older tenant still links them to a legacy employee record. A login with no
 * employee record cannot ask for a change to one either. The API refuses both whatever the page shows.
 */
export function requestsPageMode(user: Pick<SessionUser, "owner" | "employeeId">): RequestsPageMode {
  if (user.owner) return { selfService: false, views: ["waiting", "history"], labels: OWNER_LABELS };
  if (!user.employeeId) return { selfService: false, views: ["waiting", "history"], labels: LABELS };
  return { selfService: true, views: ["waiting", "mine"], labels: LABELS };
}

/** The tab a `?view=` link opens, falling back to the inbox when this login does not have that tab. */
export function initialRequestsView(mode: RequestsPageMode, requested: string | undefined): RequestsView {
  return mode.views.find((view) => view === requested) ?? "waiting";
}

/** A submission date in the tenant's timezone (never the browser's). */
export function formatSubmittedOn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone }).format(new Date(iso));
}
