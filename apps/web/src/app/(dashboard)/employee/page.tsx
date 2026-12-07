import Link from "next/link";
import { Clock3 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState, ForbiddenState } from "@/components/states";
import { reachesOthers } from "@/lib/access";
import { requireAnySession } from "@/lib/require-session";
import { EssRequestsCard } from "../ess/ess-requests-card";

export default async function EmployeePage() {
  const session = await requireAnySession("/employee");
  // Decision OWN-1: the owner is not an employee (the sidebar hides "My workspace"; this covers a typed URL).
  if (session.user.owner) {
    return (
      <div className="py-12">
        <ForbiddenState variant="employees-only" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Employee Dashboard</h1>
        <p className="text-sm text-muted-foreground">Welcome to your workspace.</p>
      </div>
      <EmptyState
        icon={Clock3}
        title="Coming Soon"
        description="Your personalized employee dashboard is on its way. Soon you'll be able to view attendance, leave balances, upcoming holidays, tasks and important updates in one place."
      />
      <EssRequestsCard />
      {/* Ordinary employees open their profile from the sidebar ("My Profile"); staff, whose sidebar has no such item, keep this link. */}
      {session.user.employeeId && reachesOthers(session) && (
        <div>
          <Link href="/employee/profile" className={buttonVariants({ variant: "outline" })}>
            View my profile
          </Link>
        </div>
      )}
    </div>
  );
}
