import Link from "next/link";
import { Clock3 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/states";
import { requireAnySession } from "@/lib/require-session";
import { EssRequestsCard } from "../ess/ess-requests-card";

export default async function EmployeePage() {
  const session = await requireAnySession("/employee");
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
      {session.user.employeeId && (
        <div>
          <Link href="/employee/profile" className={buttonVariants({ variant: "outline" })}>
            View my profile
          </Link>
        </div>
      )}
    </div>
  );
}
