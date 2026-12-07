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
      employeeId={guard.ok && mode.selfService ? guard.session.user.employeeId : null}
      timeZone={(guard.ok ? guard.session.tenant?.timezone : null) ?? "UTC"}
    />
  );
}
