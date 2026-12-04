import { ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";

export function ForbiddenState({
  variant = "role",
  className,
}: {
  variant?: "role" | "platform-admin";
  className?: string;
}) {
  const message =
    variant === "platform-admin"
      ? "Platform Admins manage tenants, modules and devices from the platform console. Tenant HR records are not visible here."
      : "You don't have permission to view this page. Contact your administrator if you believe this is a mistake.";

  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-12 text-center",
        className
      )}
    >
      <div className="mb-1 grid size-12 place-items-center rounded-xl bg-danger-soft">
        <ShieldAlert className="size-5 text-destructive" />
      </div>
      <p className="text-sm font-medium">403 — Access denied</p>
      <p className="max-w-sm text-sm text-muted-foreground">{message}</p>
    </div>
  );
}
