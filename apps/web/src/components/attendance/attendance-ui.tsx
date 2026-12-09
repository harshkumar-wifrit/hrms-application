"use client";

import type { ReactNode } from "react";
import { AlertTriangle, Inbox } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";
import { initials, type Tone } from "@/lib/attendance-ui";

// Tones use a soft background, a coloured dot and dark text, so the label keeps its contrast in both themes.
const TONE_CLASS: Record<Tone, { chip: string; dot: string }> = {
  success: { chip: "bg-success-soft", dot: "bg-success" },
  warning: { chip: "bg-warning-soft", dot: "bg-warning" },
  danger: { chip: "bg-danger-soft", dot: "bg-destructive" },
  info: { chip: "bg-info-soft", dot: "bg-info" },
  neutral: { chip: "bg-muted", dot: "bg-muted-foreground" },
};

export function StatusBadge({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium text-foreground", TONE_CLASS[tone].chip, className)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", TONE_CLASS[tone].dot)} aria-hidden="true" />
      {children}
    </span>
  );
}

export function EmployeeCell({ name, code, className }: { name: string; code?: string | null; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2.5", className)}>
      <Avatar size="sm" className="shrink-0">
        <AvatarFallback className="bg-primary/10 text-xs font-semibold text-primary">{initials(name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <p className="truncate font-medium text-foreground">{name}</p>
        {code && <p className="truncate text-xs text-muted-foreground">{code}</p>}
      </div>
    </div>
  );
}

export function SummaryCard({ icon, label, value, tone = "neutral" }: { icon: ReactNode; label: string; value: number | string; tone?: Tone }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-card p-3 shadow-xs">
      <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg text-foreground", TONE_CLASS[tone].chip)} aria-hidden="true">{icon}</span>
      <div className="min-w-0">
        <p className="text-xl font-semibold leading-tight tabular-nums">{value}</p>
        <p className="truncate text-xs text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

/** An API failure. Never shown as an empty result. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-xl border border-destructive/30 bg-danger-soft p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
      <p className="flex items-start gap-2 text-foreground"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />{message}</p>
      <Button variant="outline" size="sm" onClick={onRetry} className="self-start sm:self-auto">Try again</Button>
    </div>
  );
}

/** A successful response with no matching records. */
export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-8 text-center">
      <Inbox className="size-6 text-muted-foreground" aria-hidden="true" />
      <p className="font-medium text-foreground">{title}</p>
      {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
    </div>
  );
}

export function TableSkeleton({ rows = 6, columns }: { rows?: number; columns: number }) {
  return (
    <div className="space-y-2 rounded-xl border p-4" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="grid gap-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, column) => <Skeleton key={column} className="h-5 w-full" />)}
        </div>
      ))}
    </div>
  );
}

/** A small label/value block inside a dialog section. */
export function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="w-36 shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm text-foreground">{children}</dd>
    </div>
  );
}

export function DialogSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

export const fieldLabelClass = "block space-y-1.5 text-sm font-medium text-foreground";
export const selectClass = "h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";
