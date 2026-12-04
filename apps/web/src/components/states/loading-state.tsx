import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function LoadingState({
  variant = "rows",
  count = 5,
  className,
}: {
  variant?: "rows" | "cards";
  count?: number;
  className?: string;
}) {
  if (variant === "cards") {
    return (
      <div
        role="status"
        aria-label="Loading"
        className={cn("grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4", className)}
      >
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="rounded-xl border p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-16" />
            <Skeleton className="mt-2 h-3 w-24" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div role="status" aria-label="Loading" className={cn("flex flex-col gap-2", className)}>
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}
