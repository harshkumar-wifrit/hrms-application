import { Fingerprint } from "lucide-react";
import { EmptyState, ForbiddenState } from "@/components/states";
import { requirePlatformSession } from "@/lib/require-session";
import { ADMIN_DEVICES_ENABLED } from "@/lib/platform-features";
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

  // Temporarily disabled platform-wide (lib/platform-features.ts): only the placeholder renders, so no device actions are reachable.
  if (!ADMIN_DEVICES_ENABLED) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <EmptyState
          icon={Fingerprint}
          title="Devices: Coming Soon"
          description="Biometric device management is not available yet."
        />
      </main>
    );
  }

  return <DevicesPage />;
}
