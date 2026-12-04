import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ForbiddenState } from "@/components/states";
import { buttonVariants } from "@/components/ui/button";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { ApprovalsPage } from "./approvals-page";

// Spec 39: who may configure approval chains. The API (`approval:configure`) is what enforces it; this renders the right
// state instead of a screen of failed requests. Like Settings, it belongs to no module.
export default async function ApprovalsRoute({ searchParams }: { searchParams: Promise<{ type?: string | string[] }> }) {
  const { type } = await searchParams;
  const initialType = Array.isArray(type) ? type[0] : type;
  const result = await requireTenantSession("/settings/approvals");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  if (!hasPermission(result.session, "approval:configure")) {
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/settings?tab=policies" className={buttonVariants({ variant: "ghost", size: "sm", className: "-ml-2 w-fit" })}>
          <ArrowLeft className="size-4" />
          Policies
        </Link>
        <h1 className="text-2xl font-semibold">Approval chains</h1>
        <p className="text-sm text-muted-foreground">
          Who approves each kind of request, in what order. Approvers are found from each requester&apos;s own reporting line. Nothing changes for
          requests already in progress.
        </p>
      </div>
      <ApprovalsPage initialType={initialType} />
    </div>
  );
}
