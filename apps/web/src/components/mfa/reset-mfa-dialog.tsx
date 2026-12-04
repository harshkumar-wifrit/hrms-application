"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { mfaResetSchema, REASON_MAX_LENGTH } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, ApiError } from "@/lib/api-client";
import { FlowError } from "./mfa-setup-flow";

/**
 * An administrator removes a locked-out person's second factor (spec 32). The reason is required and goes on the audit
 * row; the person is signed out everywhere and told. `endpoint` is the tenant route or the platform one.
 */
export function ResetMfaDialog({
  name,
  endpoint,
  onClose,
  onDone,
}: {
  name: string;
  endpoint: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const parsed = mfaResetSchema.safeParse({ reason });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Give a reason for this change");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await apiClient(endpoint, { method: "POST", body: parsed.data });
      toast.success(`Two-factor authentication was reset for ${name}`, { description: "They were signed out and can set it up again at their next sign-in." });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field === "reason") setError(err.message);
      else if (err instanceof ApiError && err.status === 404) {
        toast.error("This person no longer exists.");
        onDone();
        onClose();
      } else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Reset two-factor authentication for {name}?</DialogTitle>
            <DialogDescription>
              Use this when they have lost their phone and their recovery codes. Their authenticator is removed, they are signed out
              everywhere and they are told. Check it is really them first.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="reset-mfa-reason" className="text-sm font-medium">
              Reason
            </label>
            <Textarea
              id="reset-mfa-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={REASON_MAX_LENGTH}
              rows={2}
              aria-invalid={Boolean(error)}
              autoFocus
            />
            {error ? <p className="text-xs text-destructive">{error}</p> : <p className="text-xs text-muted-foreground">Required. Recorded in the audit log.</p>}
          </div>
          {formError && <FlowError message={formError} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? "Resetting…" : "Reset"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
