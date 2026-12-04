import { Lock } from "lucide-react";
import { cn } from "@/lib/utils";

export function ModuleLockedState({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-12 text-center",
        className
      )}
    >
      <div className="mb-1 grid size-12 place-items-center rounded-xl bg-muted">
        <Lock className="size-5 text-muted-foreground" />
      </div>
      <p className="text-sm font-medium">Module not available</p>
      <p className="max-w-sm text-sm text-muted-foreground">
        Your company has not subscribed to this module, or the subscription has expired.
        Contact your administrator to enable it.
      </p>
    </div>
  );
}
