import { ForbiddenState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { ExitsPage } from "./exits-page";

export default async function ExitsRoute() {
  const result = await requireTenantSession("/core-hr/exits");
  if (!result.ok || !hasPermission(result.session, "resignation:manage")) return <ForbiddenState variant="role" />;
  return <ExitsPage />;
}
