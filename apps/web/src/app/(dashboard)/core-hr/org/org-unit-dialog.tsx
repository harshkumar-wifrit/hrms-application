"use client";

import type { FormEvent, ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api-client";

/** Where an API failure belongs: under one input, in the dialog, or (gone / forbidden) outside it. */
export type SubmitFailure =
  | { kind: "field"; field: string; message: string }
  | { kind: "form"; message: string }
  | { kind: "gone" };

export function classifySubmitFailure(err: unknown): SubmitFailure {
  if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && err.field) {
    return { kind: "field", field: err.field, message: err.message };
  }
  if (err instanceof ApiError && err.status === 404) return { kind: "gone" };
  return { kind: "form", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };
}

/** Dialog chrome shared by the three org-unit forms: title, the form body, an error banner and Cancel / Save. */
export function OrgUnitDialog({
  title,
  description,
  formError,
  isSubmitting,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  description: string;
  formError: string | null;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={onSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          {children}

          {formError && (
            <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              <p>{formError}</p>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
