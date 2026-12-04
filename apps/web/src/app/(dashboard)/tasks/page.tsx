import { ForbiddenState } from "@/components/states";
import { requireTenantSession } from "@/lib/require-session";
import { TasksPage } from "./tasks-page";

// Spec 46 (TSK-006): every module-generated task the user owns. Owning a task is the authority — no permission — and
// the API returns only the caller's own tasks (named, in a role pool, or their own as a joiner).
export default async function TasksRoute() {
  const result = await requireTenantSession("/tasks");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  return <TasksPage />;
}
