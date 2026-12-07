import { ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";

export function ForbiddenState({
  variant = "role",
  className,
}: {
  /** `employees-only`: a personal employee feature opened by the organization owner (decision OWN-1), who is not an employee. */
  variant?: "role" | "platform-admin" | "employees-only";
  className?: string;
}) {
  const message =
    variant === "platform-admin"
      ? "Platform Admins manage tenants, modules and devices from the platform console. Tenant HR records are not visible here."
      : variant === "employees-only"
        ? "This feature is only available to employees."
        : "You don't have permission to view this page. Contact your administrator if you believe this is a mistake.";

  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-12 text-center",
        className
      )}
    >
      <div className={cn("mb-1 grid size-12 place-items-center rounded-xl", variant === "employees-only" ? "bg-muted" : "bg-danger-soft")}>
        <ShieldAlert className={cn("size-5", variant === "employees-only" ? "text-muted-foreground" : "text-destructive")} />
      </div>
      <p className="text-sm font-medium">{variant === "employees-only" ? "Not available" : "403 — Access denied"}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{message}</p>
    </div>
  );
}
