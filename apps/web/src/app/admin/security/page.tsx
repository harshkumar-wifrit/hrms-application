import { ForbiddenState } from "@/components/states";
import { requirePlatformSession } from "@/lib/require-session";
import { SecurityPage } from "./security-page";

export default async function AdminSecurityPage() {
  const result = await requirePlatformSession("/admin/security");

  if (!result.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <ForbiddenState variant="role" />
      </main>
    );
  }

  return <SecurityPage currentUserId={result.session.user.id} />;
}
