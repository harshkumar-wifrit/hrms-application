import { ForbiddenState } from "@/components/states";
import { requirePlatformSession } from "@/lib/require-session";
import { TenantsPage } from "./tenants-page";

export default async function AdminTenantsPage() {
  const result = await requirePlatformSession("/admin/tenants");

  if (!result.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <ForbiddenState variant="role" />
      </main>
    );
  }

  return <TenantsPage />;
}
