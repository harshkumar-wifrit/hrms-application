import { ForbiddenState } from "@/components/states";
import { requirePlatformSession } from "@/lib/require-session";
import { JobsPage } from "./jobs-page";

export default async function AdminJobsPage() {
  const result = await requirePlatformSession("/admin/jobs");

  if (!result.ok) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <ForbiddenState variant="role" />
      </main>
    );
  }

  return <JobsPage />;
}
