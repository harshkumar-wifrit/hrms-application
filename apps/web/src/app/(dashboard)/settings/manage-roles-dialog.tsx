"use client";

import { useState } from "react";
import { CircleAlert, Plus, X } from "lucide-react";
import { toast } from "sonner";
import {
  ROLE_LABELS,
  type ChangeUserRoleResponse,
  type InvitableRole,
  type RevokedOverride,
  type RevokeRoleResponse,
  type RoleAssignmentOptions,
  type SettingsUser,
  type UserRoleResponse,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { Field } from "./field";
import { FailureView } from "./failure-view";
import { ReasonField } from "./reason-field";
import { reasonError, SCOPE_KIND_FIELDS, SCOPE_KIND_LABELS, type ScopeKind } from "./settings-format";
import { useApiResource } from "./use-api-resource";

const KINDS: readonly ScopeKind[] = ["department", "branch", "entity"];

/**
 * Everything about one person's access in one place: the roles they hold (take any away), a role to add —
 * limited to a legal entity, branch or department when the role needs one — and their main role (home page
 * and label). One reason box covers whichever change is made next; it is required and goes on the audit row.
 * The user comes from the list behind the dialog, so each change shows up here as soon as the list reloads.
 */
export function ManageRolesDialog({
  user,
  canChangeMainRole,
  mainRoleOptions,
  onClose,
  onChanged,
}: {
  user: SettingsUser;
  /** `settings:manage` and `role:assign` — the main-role select calls `PATCH /users/:id/role`, which needs both (fix 09). */
  canChangeMainRole: boolean;
  /** The main roles this admin may give or take (fix 09): without `role:manage`, none that manages roles. */
  mainRoleOptions: readonly InvitableRole[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const options = useApiResource<RoleAssignmentOptions>("/api/settings/roles/assignment-options");
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Spec 78 §10/§17: individual permissions the last change revoked because they no longer applied. */
  const [revoked, setRevoked] = useState<RevokedOverride[]>([]);

  const [roleId, setRoleId] = useState("");
  const [kind, setKind] = useState<ScopeKind>("department");
  const [targetId, setTargetId] = useState("");
  const [mainRole, setMainRole] = useState<InvitableRole>(user.role as InvitableRole);

  /** Runs one change under the shared reason. True when it went through, so the caller knows whether to clear its inputs. */
  async function run(
    key: string,
    request: (reason: string) => Promise<{ revokedOverrides?: RevokedOverride[] }>,
    success: string,
  ): Promise<boolean> {
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return false;
    setFormError(null);
    setRevoked([]);
    setBusy(key);

    try {
      const result = await request(reason.trim());
      setRevoked(result.revokedOverrides ?? []);
      toast.success(success, { description: "Change recorded in the audit log. It applies on their next request." });
      setReason("");
      onChanged();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This user or role no longer exists.");
        onChanged();
        onClose();
      } else if (err instanceof ApiError && err.field === "reason") {
        setReasonMessage(err.message);
      } else {
        // A segregation-of-duties conflict, "last Super Admin", an inactive role: the server says what to fix.
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
        onChanged();
      }
    } finally {
      setBusy(null);
    }
    return false;
  }

  if (options.failure) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <FailureView failure={options.failure} onRetry={options.reload} />
        </DialogContent>
      </Dialog>
    );
  }

  const chosen = options.data?.roles.find((role) => role.id === roleId);
  const targets =
    kind === "entity"
      ? (options.data?.entities ?? [])
      : kind === "branch"
        ? (options.data?.branches ?? [])
        : (options.data?.departments ?? []);
  const canAdd = Boolean(chosen) && (!chosen?.needsTarget || Boolean(targetId));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Manage roles</DialogTitle>
          <DialogDescription>
            {user.name} · {user.email}. A person gets the widest of what their roles give. Changes apply on their next request.
          </DialogDescription>
        </DialogHeader>

        <ReasonField
          id="manage-reason"
          label="Reason for the next change"
          hint="Required for every change below. Recorded in the audit log."
          value={reason}
          onChange={(next) => {
            setReason(next);
            setReasonMessage(undefined);
          }}
          error={reasonMessage}
        />

        {revoked.length > 0 && (
          <div role="status" className="flex gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
            <CircleAlert className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 space-y-1">
              <p>These individual permissions of {user.name} were removed because they no longer apply:</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {revoked.map((item) => (
                  <li key={`${item.userId}-${item.permission}`}>
                    <span className="font-mono text-xs">{item.permission}</span> — {item.rule}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {formError && (
          <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
            <CircleAlert className="mt-0.5 size-4 shrink-0" />
            <p>{formError}</p>
          </div>
        )}

        <section aria-labelledby="held-roles" className="space-y-2">
          <h3 id="held-roles" className="text-sm font-medium">
            Roles held
          </h3>
          {user.roles.length === 0 ? (
            <p className="text-sm text-muted-foreground">No roles — this person can sign in but can&apos;t open anything.</p>
          ) : (
            <ul className="space-y-1.5">
              {user.roles.map((role) => (
                <li key={role.id} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{role.roleName}</p>
                    {role.scope && <p className="truncate text-xs text-muted-foreground">{role.scope}</p>}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    aria-label={`Take away ${role.roleName}`}
                    onClick={() =>
                      run(
                        `revoke-${role.id}`,
                        (why) => apiClient<RevokeRoleResponse>(`/api/settings/users/${user.id}/roles/${role.id}/revoke`, { method: "POST", body: { reason: why } }),
                        `${role.roleName} taken away from ${user.name}`,
                      )
                    }
                  >
                    <X /> {busy === `revoke-${role.id}` ? "Removing…" : "Remove"}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="add-role" className="space-y-3">
          <h3 id="add-role" className="text-sm font-medium">
            Add a role
          </h3>
          {!options.data ? (
            <LoadingState />
          ) : (
            <>
              <Field id="add-role-select" label="Role">
                <Select
                  value={roleId}
                  onValueChange={(next) => {
                    setRoleId(String(next));
                    setTargetId("");
                  }}
                >
                  <SelectTrigger id="add-role-select" className="w-full">
                    <SelectValue placeholder="Choose a role">{(value: string) => options.data?.roles.find((role) => role.id === value)?.name ?? "Choose a role"}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {options.data.roles.map((role) => (
                      <SelectItem key={role.id} value={role.id}>
                        {role.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              {chosen?.needsTarget && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field id="add-role-kind" label="Limit it to a" hint="This role only reaches the part of the company you pick.">
                    <Select
                      value={kind}
                      onValueChange={(next) => {
                        setKind(next as ScopeKind);
                        setTargetId("");
                      }}
                    >
                      <SelectTrigger id="add-role-kind" className="w-full">
                        <SelectValue>{(value: ScopeKind) => SCOPE_KIND_LABELS[value]}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {KINDS.map((option) => (
                          <SelectItem key={option} value={option}>
                            {SCOPE_KIND_LABELS[option]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field id="add-role-target" label={SCOPE_KIND_LABELS[kind]}>
                    <Select value={targetId} onValueChange={(next) => setTargetId(String(next))}>
                      <SelectTrigger id="add-role-target" className="w-full">
                        <SelectValue placeholder={`Choose a ${SCOPE_KIND_LABELS[kind].toLowerCase()}`}>
                          {(value: string) => targets.find((target) => target.id === value)?.name ?? `Choose a ${SCOPE_KIND_LABELS[kind].toLowerCase()}`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {targets.map((target) => (
                          <SelectItem key={target.id} value={target.id}>
                            {target.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
              )}

              <Button
                type="button"
                size="sm"
                disabled={!canAdd || busy !== null}
                onClick={() =>
                  run(
                    "assign",
                    (why) =>
                      apiClient<UserRoleResponse>(`/api/settings/users/${user.id}/roles`, {
                        method: "POST",
                        body: {
                          roleId,
                          reason: why,
                          ...(chosen?.needsTarget ? { [SCOPE_KIND_FIELDS[kind]]: targetId } : {}),
                        },
                      }),
                    `${chosen?.name ?? "Role"} given to ${user.name}`,
                  ).then((ok) => {
                    if (!ok) return;
                    setRoleId("");
                    setTargetId("");
                  })
                }
              >
                <Plus /> {busy === "assign" ? "Adding…" : "Add role"}
              </Button>
            </>
          )}
        </section>

        {canChangeMainRole && !mainRoleOptions.includes(user.role as InvitableRole) && (
          <p className="border-t pt-4 text-xs text-muted-foreground">
            Only a Super Admin can change the main role of a {ROLE_LABELS[user.role]}.
          </p>
        )}
        {canChangeMainRole && mainRoleOptions.includes(user.role as InvitableRole) && (
          <section aria-labelledby="main-role" className="space-y-2 border-t pt-4">
            <h3 id="main-role" className="text-sm font-medium">
              Main role
            </h3>
            <p className="text-xs text-muted-foreground">
              Sets their home page and the label shown next to their name. Changing it also swaps the matching standard role.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={mainRole} onValueChange={(next) => setMainRole(next as InvitableRole)}>
                <SelectTrigger className="w-44" aria-label="Main role">
                  <SelectValue>{(value: InvitableRole) => ROLE_LABELS[value]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {mainRoleOptions.map((option) => (
                    <SelectItem key={option} value={option}>
                      {ROLE_LABELS[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mainRole === user.role || busy !== null}
                onClick={() =>
                  run(
                    "main",
                    (why) => apiClient<ChangeUserRoleResponse>(`/api/settings/users/${user.id}/role`, { method: "PATCH", body: { role: mainRole, reason: why } }),
                    `${user.name}'s main role is now ${ROLE_LABELS[mainRole]}`,
                  )
                }
              >
                {busy === "main" ? "Saving…" : "Save main role"}
              </Button>
              <Badge variant="outline">Now: {ROLE_LABELS[user.role]}</Badge>
            </div>
          </section>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
