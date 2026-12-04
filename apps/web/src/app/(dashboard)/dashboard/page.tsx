import { redirect } from "next/navigation";
import { EmptyState, ForbiddenState } from "@/components/states";
import { reachesOthers } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";

export default async function DashboardPage() {
  const result = await requireTenantSession("/dashboard");

  if (!result.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <ForbiddenState variant="platform-admin" />
      </main>
    );
  }

  const { session } = result;

  // An ordinary employee has no organisation dashboard: send them to their own (/employee), not a 403.
  if (!reachesOthers(session)) {
    redirect("/employee");
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-muted-foreground">Overview of your organization.</p>
      </div>
      <EmptyState title="No widgets yet" description="Dashboard widgets are coming in a later update." />
    </div>
  );
}
