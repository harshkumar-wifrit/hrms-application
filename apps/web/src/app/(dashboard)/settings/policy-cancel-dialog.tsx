"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { PolicyVersionItem } from "@hrms/shared";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { apiClient, ApiError } from "@/lib/api-client";
import { ReasonField } from "./reason-field";
import { reasonError } from "./settings-format";
import { formatDay } from "./policy-format";

/** Withdraws a scheduled version. Its row and history stay; it stops occupying dates. */
export function CancelDialog({ version, onClose, onDone }: { version: PolicyVersionItem; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleCancel() {
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setError(null);
    setIsSubmitting(true);
    try {
      await apiClient(`/api/settings/policies/versions/${version.id}/cancel`, { method: "POST", body: { changeReason: reason.trim() } });
      toast.success(`Version ${version.version} cancelled`, { description: "It is kept in the history and no longer applies." });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field === "changeReason") setReasonMessage(err.message);
      else setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel this policy?</AlertDialogTitle>
          <AlertDialogDescription>
            Version {version.version} starts on {formatDay(version.effectiveFrom)} and has not started yet. It will be cancelled and kept in the history. It will not apply, and a current policy can still be published.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ReasonField id="policy-cancel-reason" value={reason} onChange={setReason} error={reasonMessage} hint="Required. Recorded in the audit log." />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting}>Keep policy</AlertDialogCancel>
          <Button variant="destructive" onClick={handleCancel} disabled={isSubmitting}>
            {isSubmitting ? "Cancelling…" : "Cancel policy"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

