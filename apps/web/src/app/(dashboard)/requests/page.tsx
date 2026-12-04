import { requireTenantSession } from "@/lib/require-session";
import { RequestsPage } from "./requests-page";

export default async function RequestsRoute({ searchParams }: { searchParams: Promise<{ requestId?: string; view?: string }> }) {
  await requireTenantSession("/requests");
  const params = await searchParams;
  return <RequestsPage initialRequestId={params.requestId ?? null} initialView={params.view === "mine" ? "mine" : "waiting"} />;
}
