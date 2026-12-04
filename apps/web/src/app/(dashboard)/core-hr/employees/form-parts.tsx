"use client";

import type { FormEvent, ReactNode } from "react";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { DUPLICATE_SUSPECTED, type DuplicateMatch, type DuplicateSuspectedDetails } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { ApiError } from "@/lib/api-client";

/**
 * One labelled input. `optional` adds a muted "Optional" marker — the forms collect only what is needed (PRD §11), so
 * every field that may be left blank says so.
 */
export function Field({
  id,
  label,
  hint,
  error,
  optional = false,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  optional?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ?? "space-y-1.5"}>
      <label htmlFor={id} className="flex items-baseline gap-1.5 text-sm font-medium">
        {label}
        {optional && <span className="text-xs font-normal text-muted-foreground">Optional</span>}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

/** The masked matches of a `409 DUPLICATE_SUSPECTED`, or null for any other error. */
export function duplicateMatchesOf(err: unknown): DuplicateMatch[] | null {
  if (!(err instanceof ApiError) || err.code !== DUPLICATE_SUSPECTED) return null;
  const matches = (err.details as DuplicateSuspectedDetails | undefined)?.matches;
  return Array.isArray(matches) ? matches : [];
}

const MATCHED_ON: Record<DuplicateMatch["matchedOn"][number], string> = {
  phone: "same mobile",
  email: "same work email",
  personalEmail: "same personal email",
};

/**
 * Shown after the server suspects a duplicate (EMP-006): who it looks like, by code and masked name, and a required
 * reason. Saving again sends `acknowledgeDuplicate` with the reason, which the audit row keeps.
 */
export function DuplicateWarning({
  matches,
  reason,
  error,
  onReasonChange,
}: {
  matches: DuplicateMatch[];
  reason: string;
  error?: string;
  onReasonChange: (reason: string) => void;
}) {
  return (
    <div role="alert" className="space-y-3 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
      <div className="flex gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="space-y-1">
          <p className="font-medium">This may be someone already on record</p>
          <ul className="space-y-0.5 text-muted-foreground">
            {matches.map((match) => (
              <li key={match.code}>
                <span className="font-mono text-foreground">{match.code}</span> · {match.maskedName} —{" "}
                {match.matchedOn.map((field) => MATCHED_ON[field]).join(", ")}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">Open that record instead, or say why this is a different person.</p>
        </div>
      </div>
      <Field id="duplicate-reason" label="Reason" error={error}>
        <Textarea
          id="duplicate-reason"
          value={reason}
          onChange={(event) => onReasonChange(event.target.value)}
          placeholder="e.g. Shares a family phone number"
          aria-invalid={Boolean(error)}
          rows={2}
        />
      </Field>
    </div>
  );
}

/** A section's edit sheet: one form, its own Save, scrolling inside the sheet so a long form fits a phone. */
export function SectionSheet({
  title,
  description,
  submitting,
  submitLabel = "Save",
  formError,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  submitting: boolean;
  submitLabel?: string;
  formError: string | null;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex flex-col overflow-y-auto">
        <form onSubmit={handleSubmit} className="flex h-full flex-col" noValidate>
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
            {description && <SheetDescription>{description}</SheetDescription>}
          </SheetHeader>
          <div className="flex-1 space-y-4 overflow-y-auto px-4">
            {children}
            <FormError message={formError} />
          </div>
          <SheetFooter className="flex-row justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving…" : submitLabel}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
