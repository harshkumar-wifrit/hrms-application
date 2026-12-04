"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { cloneRoleSchema, ROLE_NAME_MAX_LENGTH, type RoleItemResponse, type TenantRole } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { Field } from "./field";
import { ReasonField } from "./reason-field";
import { reasonError } from "./settings-format";

function FormError({ message }: { message: string }) {
  return (
    <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

/** Copies a role's grants into a new custom role. Mounted fresh each time it opens. */
export function CloneRoleDialog({ role, onClose, onSaved }: { role: TenantRole; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(`${role.name} (copy)`);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<{ name?: string; reason?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = cloneRoleSchema.safeParse({ name, reason });
    if (!parsed.success) {
      const next: { name?: string; reason?: string } = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "name" || key === "reason") next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setIsSubmitting(true);

    try {
      await apiClient<RoleItemResponse>(`/api/settings/roles/${role.id}/clone`, { method: "POST", body: parsed.data });
      toast.success(`${parsed.data.name} created`, { description: "Edit its permissions from the roles list." });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This role no longer exists.");
        onSaved();
        onClose();
      } else if (err instanceof ApiError && (err.field === "name" || err.field === "reason")) {
        setErrors({ [err.field]: err.message });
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
            <DialogTitle>Clone {role.name}</DialogTitle>
            <DialogDescription>
              Makes a new role with the same permissions that you can change. Nobody holds it until you assign it.
            </DialogDescription>
          </DialogHeader>

          <Field id="clone-name" label="Name of the new role" error={errors.name}>
            <Input
              id="clone-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={ROLE_NAME_MAX_LENGTH}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? "clone-name-error" : undefined}
              autoFocus
            />
          </Field>

          <ReasonField
            id="clone-reason"
            value={reason}
            onChange={(next) => {
              setReason(next);
              setErrors((current) => ({ ...current, reason: undefined }));
            }}
            error={errors.reason}
          />

          {formError && <FormError message={formError} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Cloning…" : "Clone role"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Deactivate or reactivate a role. Roles are never deleted, and one that people still hold cannot be deactivated. */
export function RoleStatusDialog({
  role,
  action,
  onClose,
  onSaved,
}: {
  role: TenantRole;
  action: "deactivate" | "reactivate";
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const deactivating = action === "deactivate";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setFormError(null);
    setIsSubmitting(true);

    try {
      await apiClient<RoleItemResponse>(`/api/settings/roles/${role.id}/${action}`, { method: "POST", body: { reason: reason.trim() } });
      toast.success(deactivating ? `${role.name} deactivated` : `${role.name} is active again`, {
        description: "Change recorded in the audit log.",
      });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This role no longer exists.");
        onSaved();
        onClose();
      } else if (err instanceof ApiError && err.field === "reason") {
        setReasonMessage(err.message);
      } else {
        // "2 users still hold it…": the list may have moved on since it loaded, so refresh it behind the message.
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
        if (err instanceof ApiError && err.status === 409) onSaved();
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
            <DialogTitle>{deactivating ? `Deactivate ${role.name}?` : `Reactivate ${role.name}?`}</DialogTitle>
            <DialogDescription>
              {deactivating
                ? "A deactivated role can't be given to anyone and gives nothing. It isn't deleted — you can reactivate it later. It can only be deactivated once nobody holds it."
                : "The role can be given to people again."}
            </DialogDescription>
          </DialogHeader>

          <ReasonField
            id="status-reason"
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
            <Button type="submit" variant={deactivating ? "destructive" : "default"} disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : deactivating ? "Deactivate role" : "Reactivate role"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Require (or stop requiring) two-factor sign-in of everyone who holds a role (spec 32). The roles PLT-002 names cannot be switched off. */
export function RoleMfaDialog({ role, onClose, onSaved }: { role: TenantRole; onClose: () => void; onSaved: () => void }) {
  const requiring = !role.requiresMfa;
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
      await apiClient<RoleItemResponse>(`/api/settings/roles/${role.id}/mfa`, {
        method: "PATCH",
        body: { requiresMfa: requiring, reason: reason.trim() },
      });
      toast.success(requiring ? `${role.name} now requires two-factor sign-in` : `${role.name} no longer requires two-factor sign-in`, {
        description: "Change recorded in the audit log.",
      });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This role no longer exists.");
        onSaved();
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
            <DialogTitle>{requiring ? `Require two-factor sign-in for ${role.name}?` : `Stop requiring two-factor sign-in for ${role.name}?`}</DialogTitle>
            <DialogDescription>
              {requiring
                ? `Everyone who holds this role (${role.userCount}) is told. Anyone without an authenticator app is taken to set one up on their next request, and can do nothing else until they have.`
                : "People who already set one up keep it. They are just no longer forced to."}
            </DialogDescription>
          </DialogHeader>

          <ReasonField
            id="mfa-role-reason"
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
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : requiring ? "Require it" : "Stop requiring it"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
