"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { REASON_MAX_LENGTH, type AccessReviewItem, type AccessReviewOverrideItem, type RevokeRoleResponse } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, ApiError } from "@/lib/api-client";
import { Field } from "../field";
import { ReasonField } from "../reason-field";
import { reasonError } from "../settings-format";

function FormError({ message }: { message: string }) {
  return (
    <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

const describe = (item: AccessReviewItem): string => `${item.roleName}${item.scope ? ` (${item.scope})` : ""} for ${item.userName}`;

/** "This is still right." The note is optional; the confirmation is recorded in the audit log. */
export function ConfirmAccessDialog({ item, onClose, onDone }: { item: AccessReviewItem; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setIsSubmitting(true);

    try {
      await apiClient(`/api/settings/access-review/${item.id}/confirm`, { method: "POST", body: { note: note.trim() || null } });
      toast.success("Access confirmed", { description: "Recorded in the audit log." });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This role assignment no longer exists.");
        onDone();
        onClose();
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Confirm this access?</DialogTitle>
            <DialogDescription>You&apos;re saying {describe(item)} is still needed and still right.</DialogDescription>
          </DialogHeader>

          <Field id="confirm-note" label="Note (optional)">
            <Textarea id="confirm-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={REASON_MAX_LENGTH} rows={2} />
          </Field>

          {formError && <FormError message={formError} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Confirming…" : "Confirm access"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Takes the role away. Needs a reason; the person loses the access on their next request. */
export function RevokeAccessDialog({ item, onClose, onDone }: { item: AccessReviewItem; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setFormError(null);
    setIsSubmitting(true);

    try {
      const result = await apiClient<RevokeRoleResponse>(`/api/settings/access-review/${item.id}/revoke`, { method: "POST", body: { reason: reason.trim() } });
      toast.success("Access revoked", { description: `${item.userName} loses it on their next request. Recorded in the audit log.` });
      // Spec 78 §10: individual permissions that no longer applied were revoked in the same change.
      if (result.revokedOverrides.length > 0) {
        toast.warning(`${result.revokedOverrides.length} individual ${result.revokedOverrides.length === 1 ? "permission was" : "permissions were"} also removed`, {
          description: result.revokedOverrides.map((override) => `${override.permission}: ${override.rule}`).join("; "),
        });
      }
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This role assignment no longer exists.");
        onDone();
        onClose();
      } else if (err instanceof ApiError && err.field === "reason") {
        setReasonMessage(err.message);
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Revoke this access?</DialogTitle>
            <DialogDescription>Takes away {describe(item)}. They keep any other role they hold.</DialogDescription>
          </DialogHeader>

          <ReasonField
            id="revoke-reason"
            value={reason}
            onChange={(next) => {
              setReason(next);
              setReasonMessage(undefined);
            }}
            error={reasonMessage}
          />

          {formError && <FormError message={formError} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={isSubmitting}>
              {isSubmitting ? "Revoking…" : "Revoke access"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirm or revoke one individual permission override from the review (spec 78 §13). Both need a reason; revoking puts
 * the person back on their role default for that permission (the history is kept).
 */
export function OverrideReviewDialog({
  item,
  kind,
  onClose,
  onDone,
}: {
  item: AccessReviewOverrideItem;
  kind: "confirm" | "revoke";
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const what = `${item.effect === "allow" ? "Allow" : "Deny"} ${item.permission}${item.target ? ` (${item.target})` : ""} for ${item.userName}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setFormError(null);
    setIsSubmitting(true);
    try {
      await apiClient(`/api/settings/access-review/overrides/${item.id}/${kind}`, { method: "POST", body: { reason: reason.trim() } });
      toast.success(kind === "confirm" ? "Individual permission confirmed" : "Individual permission revoked", { description: "Recorded in the audit log." });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This individual permission no longer exists.");
        onDone();
        onClose();
      } else if (err instanceof ApiError && err.field === "reason") {
        setReasonMessage(err.message);
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{kind === "confirm" ? "Confirm this individual permission?" : "Revoke this individual permission?"}</DialogTitle>
            <DialogDescription>
              {kind === "confirm" ? `You're saying ${what} is still needed and still right.` : `${what} ends; they get their role default for it on their next request.`}
            </DialogDescription>
          </DialogHeader>
          <ReasonField id={`override-${kind}-reason`} value={reason} onChange={(next) => { setReason(next); setReasonMessage(undefined); }} error={reasonMessage} />
          {formError && <FormError message={formError} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant={kind === "revoke" ? "destructive" : "default"} disabled={isSubmitting}>
              {isSubmitting ? (kind === "confirm" ? "Confirming…" : "Revoking…") : kind === "confirm" ? "Confirm" : "Revoke"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
