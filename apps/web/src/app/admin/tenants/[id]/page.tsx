import { ForbiddenState } from "@/components/states";
import { requirePlatformSession } from "@/lib/require-session";
import { TenantDetailPage } from "./tenant-detail-page";

export default async function AdminTenantDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await requirePlatformSession(`/admin/tenants/${id}`);

  if (!result.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <ForbiddenState variant="role" />
      </main>
    );
  }

  return <TenantDetailPage tenantId={id} />;
}
