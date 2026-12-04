import Link from "next/link";
import { UserX } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Shown for an id that doesn't exist, belongs to another company, or (for a manager) isn't one of
// their reports. All three look identical on purpose: the page never confirms an id exists elsewhere.
export default function EmployeeNotFound() {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-24 text-center">
      <div className="mb-1 grid size-12 place-items-center rounded-xl bg-muted">
        <UserX className="size-5 text-muted-foreground" />
      </div>
      <h1 className="text-lg font-semibold">404 — Employee not found</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        This employee doesn&apos;t exist, or you don&apos;t have access to them.
      </p>
      <Link href="/core-hr/employees" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-2")}>
        Back to employees
      </Link>
    </div>
  );
}
