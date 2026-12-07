"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ArrowRight, CircleAlert } from "lucide-react";
import { toast } from "sonner";
import {
  PERMISSION_SCOPES,
  type PermissionScope,
  type RolesMatrixResponse,
  type RoleGrantsResponse,
  type TenantRole,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { ReasonField } from "./reason-field";
import { diffGrants, grantsOfRole, reasonError, SCOPE_HINTS, SCOPE_LABELS } from "./settings-format";

/**
 * Edit what a role grants: every permission with the scope the role gives it. Two steps — change scopes,
 * then a summary of exactly what will change with the reason — so nothing is saved by accident. Under `sm`
 * each permission is a stacked card. Mounted fresh each time it opens, so it always starts from the saved grants.
 */
export function RoleGrantsSheet({
  role,
  rows,
  onClose,
  onSaved,
}: {
  role: TenantRole;
  rows: RolesMatrixResponse["rows"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const saved = useMemo(() => grantsOfRole(rows, role.code), [rows, role.code]);
  const order = useMemo(() => rows.map((row) => row.permission), [rows]);
  const [edited, setEdited] = useState<Record<string, PermissionScope>>(saved);
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const changes = useMemo(() => diffGrants(saved, edited, order), [saved, edited, order]);
  const changed = new Set(changes.map((change) => change.permission));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === "edit") {
      setStep("review");
      return;
    }

    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setFormError(null);
    setIsSubmitting(true);

    try {
      const result = await apiClient<RoleGrantsResponse>(`/api/settings/roles/${role.id}/grants`, {
        method: "PATCH",
        body: { grants: changes.map((change) => ({ permission: change.permission, scope: change.to })), reason: reason.trim() },
      });
      toast.success(`${role.name} updated`, { description: "Change recorded in the audit log. It applies on each person's next request." });
      // Spec 78 §10: overrides of the role's holders that no longer apply were revoked in the same change.
      const revoked = result.revokedOverrides.length;
      if (revoked > 0) {
        toast.warning(`${revoked} individual ${revoked === 1 ? "permission was" : "permissions were"} removed`, {
          description: "They no longer applied after this change. Each person was told, and the change is in the audit log.",
        });
      }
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
        // Segregation of duties, "you hold this role", scope-target conflicts: the server's sentence says what to fix.
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex flex-col overflow-y-auto sm:max-w-xl">
        <form onSubmit={handleSubmit} className="flex h-full min-h-0 flex-col" noValidate>
          <SheetHeader>
            <SheetTitle>{step === "edit" ? `Edit ${role.name}` : "Review changes"}</SheetTitle>
            <SheetDescription>
              {step === "edit"
                ? "Choose how far each permission reaches. Changes apply on each person's next request."
                : `${changes.length} ${changes.length === 1 ? "permission" : "permissions"} will change for everyone who holds ${role.name}.`}
            </SheetDescription>
          </SheetHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-2">
            {step === "edit" ? (
              <ul className="space-y-2">
                {rows.map((row) => {
                  const value = edited[row.permission] ?? "none";
                  const isChanged = changed.has(row.permission);
                  return (
                    <li
                      key={row.permission}
                      className={cn(
                        "flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between",
                        isChanged && "border-warning/50 bg-warning-soft",
                      )}
                    >
                      <div className="min-w-0">
                        <p className="truncate font-mono text-xs">{row.permission}</p>
                        <p className="text-xs text-muted-foreground">
                          {SCOPE_HINTS[value]}
                          {isChanged && ` · was ${SCOPE_LABELS[saved[row.permission] ?? "none"]}`}
                        </p>
                      </div>
                      <Select
                        value={value}
                        onValueChange={(next) => setEdited((current) => ({ ...current, [row.permission]: next as PermissionScope }))}
                      >
                        <SelectTrigger className="w-full sm:w-44" aria-label={`Scope for ${row.permission}`}>
                          <SelectValue>{(scope: PermissionScope) => SCOPE_LABELS[scope]}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {PERMISSION_SCOPES.map((scope) => (
                            <SelectItem key={scope} value={scope}>
                              {SCOPE_LABELS[scope]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <>
                <ul className="divide-y rounded-lg border">
                  {changes.map((change) => (
                    <li key={change.permission} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
                      <span className="font-mono text-xs">{change.permission}</span>
                      <span className="flex items-center gap-1.5 text-sm">
                        <Badge variant="outline">{SCOPE_LABELS[change.from]}</Badge>
                        <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                        <Badge variant={change.to === "none" ? "destructive" : "secondary"}>{SCOPE_LABELS[change.to]}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>

                <ReasonField
                  id="grants-reason"
                  value={reason}
                  onChange={(next) => {
                    setReason(next);
                    setReasonMessage(undefined);
                  }}
                  error={reasonMessage}
                />

                {formError && (
                  <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" />
                    <p>{formError}</p>
                  </div>
                )}
              </>
            )}
          </div>

          <SheetFooter className="flex-row justify-end gap-2">
            {step === "edit" ? (
              <>
                <Button type="button" variant="outline" onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" disabled={changes.length === 0}>
                  {changes.length === 0 ? "No changes" : `Review ${changes.length} ${changes.length === 1 ? "change" : "changes"}`}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => setStep("edit")} disabled={isSubmitting}>
                  Back
                </Button>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? "Saving…" : "Save changes"}
                </Button>
              </>
            )}
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
