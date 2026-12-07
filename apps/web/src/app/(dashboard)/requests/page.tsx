import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { initialRequestsView, requestsPageMode } from "@/lib/requests-views";
import { RequestsPage } from "./requests-page";

export default async function RequestsRoute({ searchParams }: { searchParams: Promise<{ requestId?: string; view?: string }> }) {
  const guard = await requireTenantSession("/requests");
  const params = await searchParams;
  // Decision OWN-1: the organization owner (the verified `owner` flag, not the role) gets the approval inbox only.
  const mode = requestsPageMode(guard.ok ? guard.session.user : { owner: false, employeeId: null });
  return (
    <RequestsPage
      initialRequestId={params.requestId ?? null}
      initialView={initialRequestsView(mode, params.view)}
      mode={mode}
      // Only for the mobile-number form, which needs `employee:write` reaching one's own record (decision 40-1a). Without
      // any write grant the answer is already no, so the form does not ask the API (a `team`-only reader would get a 404
      // for their own record). The API still decides for everyone else.
      employeeId={guard.ok && mode.selfService && hasPermission(guard.session, "employee:write") ? guard.session.user.employeeId : null}
      timeZone={(guard.ok ? guard.session.tenant?.timezone : null) ?? "UTC"}
    />
  );
}
