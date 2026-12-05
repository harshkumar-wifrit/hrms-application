"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import {
  inviteUserSchema,
  ROLE_LABELS,
  type InvitableRole,
  type InviteUserInput,
  type SettingsUserResponse,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient, ApiError } from "@/lib/api-client";
import { ManagerCombobox, type ManagerChoice } from "../core-hr/employees/manager-combobox";
import { Field } from "./field";

type FieldName = keyof InviteUserInput;
type FieldErrors = Partial<Record<FieldName, string>>;

const FIELD_NAMES: readonly FieldName[] = ["name", "email", "role", "employeeId"];
const isFieldName = (value: string | undefined): value is FieldName => FIELD_NAMES.some((name) => name === value);

/** Mounted fresh each time it opens, so its state always starts empty. */
export function InviteUserDialog({
  roleOptions,
  onClose,
  onSaved,
}: {
  /** The roles this admin may give (fix 09): without `role:manage`, none that manages roles. */
  roleOptions: readonly InvitableRole[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitableRole>("employee");
  const [employee, setEmployee] = useState<ManagerChoice | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  function handleEmployeeChange(next: ManagerChoice | null) {
    setEmployee(next);
    // Saves retyping what the HR record already says; still editable.
    if (next && !name.trim()) setName(next.name);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = inviteUserSchema.safeParse({ name, email, role, employeeId: employee?.id ?? null });
    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === "string" && isFieldName(key)) errors[key] ??= issue.message;
      }
      setFieldErrors(errors);
      if (Object.keys(errors).length === 0) setFormError(parsed.error.issues[0]?.message ?? "Check the form and try again.");
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      await apiClient<SettingsUserResponse>("/api/settings/users", { method: "POST", body: parsed.data });
      toast.success("User invited", { description: `${parsed.data.email} is listed as Invited.` });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && isFieldName(err.field)) {
        setFieldErrors({ [err.field]: err.message });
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
            <DialogTitle>Invite user</DialogTitle>
            <DialogDescription>
              Creates a login. Invite emails aren&apos;t set up yet, so they show as Invited until that exists.
            </DialogDescription>
          </DialogHeader>

          <Field id="inv-name" label="Name" error={fieldErrors.name}>
            <Input
              id="inv-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? "inv-name-error" : undefined}
              autoFocus
            />
          </Field>

          <Field id="inv-email" label="Email" error={fieldErrors.email}>
            <Input
              id="inv-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? "inv-email-error" : undefined}
            />
          </Field>

          <Field id="inv-role" label="Role" error={fieldErrors.role}>
            <Select value={role} onValueChange={(next) => setRole(next as InvitableRole)}>
              <SelectTrigger id="inv-role" className="w-full" aria-invalid={Boolean(fieldErrors.role)}>
                <SelectValue>{(value: InvitableRole) => ROLE_LABELS[value]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {roleOptions.map((option) => (
                  <SelectItem key={option} value={option}>
                    {ROLE_LABELS[option]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field
            id="inv-employee"
            label="Link to employee (optional)"
            hint="Only employees without a login are listed. Leave empty for someone with no employee record."
            error={fieldErrors.employeeId}
          >
            <ManagerCombobox
              id="inv-employee"
              value={employee}
              endpoint="/api/settings/users/employee-options"
              invalid={Boolean(fieldErrors.employeeId)}
              onChange={handleEmployeeChange}
            />
          </Field>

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
              {isSubmitting ? "Inviting…" : "Send invite"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
