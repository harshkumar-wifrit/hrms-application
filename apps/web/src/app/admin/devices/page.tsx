import { ForbiddenState } from "@/components/states";
import { requirePlatformSession } from "@/lib/require-session";
import { DevicesPage } from "./devices-page";

export default async function AdminDevicesPage() {
  const result = await requirePlatformSession("/admin/devices");

  if (!result.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <ForbiddenState variant="role" />
      </main>
    );
  }

  return <DevicesPage />;
}
