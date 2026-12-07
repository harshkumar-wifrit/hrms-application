"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ArrowRight, CircleAlert, History, Lock, RotateCcw, Search } from "lucide-react";
import { toast } from "sonner";
import {
  PERMISSION_CATEGORIES,
  PERMISSION_CATEGORY_LABELS,
  type OverrideAllowScope,
  type OverrideMode,
  type SaveUserPermissionsResponse,
  type SettingsUser,
  type UserPermissionHistoryResponse,
  type UserPermissionRow,
  type UserPermissionsResponse,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { formatDateTime } from "../core-hr/employees/[id]/employee-format";
import { FailureView } from "./failure-view";
import { ReasonField } from "./reason-field";
import {
  describeDraft,
  draftComplete,
  eligibilityNote,
  isTargetedAllowScope,
  matchesPermission,
  OVERRIDE_MODE_LABELS,
  overrideModeOptions,
  permissionChanges,
  previewScope,
  reasonError,
  savedDraft,
  SCOPE_HINTS,
  SCOPE_LABELS,
  type PermissionDraft,
} from "./settings-format";
import { useApiResource } from "./use-api-resource";

type Targets = UserPermissionsResponse["targets"];

function FormError({ message, onReload }: { message: string; onReload?: () => void }) {
  return (
    <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <div className="space-y-2">
        <p>{message}</p>
        {onReload && (
          <Button type="button" size="sm" variant="outline" onClick={onReload}>
            Reload permissions
          </Button>
        )}
      </div>
    </div>
  );
}

const targetsFor = (scope: OverrideAllowScope | null, targets: Targets): { id: string; name: string }[] =>
  scope === "entity" ? targets.entities : scope === "branch" ? targets.branches : scope === "department" ? targets.departments : [];

const targetName = (scope: OverrideAllowScope | null, id: string | null, targets: Targets): string | null =>
  id ? (targetsFor(scope, targets).find((target) => target.id === id)?.name ?? null) : null;

/** One permission: what the roles give, the per-person choice, and the effective result. Under `sm` it stacks. */
function PermissionRowEditor({
  row,
  draft,
  targets,
  editable,
  onChange,
}: {
  row: UserPermissionRow;
  draft: PermissionDraft;
  targets: Targets;
  editable: boolean;
  onChange: (draft: PermissionDraft) => void;
}) {
  const modes = overrideModeOptions(row.eligibility);
  const locked = modes.length === 1;
  const note = eligibilityNote(row.eligibility);
  const changed = JSON.stringify(draft) !== JSON.stringify(savedDraft(row));
  const sources = row.inherited.sources.map((source) => `${source.roleName} (${SCOPE_LABELS[source.scope]}${source.target ? ` · ${source.target}` : ""})`);

  return (
    <li className={cn("space-y-2 rounded-lg border p-3", changed && "border-warning/50 bg-warning-soft", locked && "bg-muted/40")}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium">{row.description}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.permission}</p>
          <p className="text-xs text-muted-foreground">
            Inherited: <span className="font-medium text-foreground">{SCOPE_LABELS[row.inherited.scope]}</span>
            {sources.length > 0 ? ` — from ${sources.join(", ")}` : " — no role gives it"}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
          <span className="text-xs text-muted-foreground">Effective</span>
          <Badge variant={row.effective.scope === "none" ? "outline" : "secondary"}>{SCOPE_LABELS[row.effective.scope]}</Badge>
          {changed && (
            <>
              <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
              <Badge variant="default" title="Preview of the result after saving">
                {previewScope(row.inherited.scope, draft)}
              </Badge>
            </>
          )}
        </div>
      </div>

      {locked ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{note ?? "This permission cannot be set per person."}</span>
        </p>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <Select
            value={draft.mode}
            disabled={!editable}
            onValueChange={(next) => {
              const mode = next as OverrideMode;
              const scope = mode === "allow" ? (draft.scope ?? (row.eligibility.allowScopes.length === 1 ? row.eligibility.allowScopes[0]! : null)) : null;
              onChange({ mode, scope, targetId: mode === "allow" ? draft.targetId : null });
            }}
          >
            <SelectTrigger className="w-full sm:w-32" aria-label={`Individual setting for ${row.permission}`}>
              <SelectValue>{(value: OverrideMode) => OVERRIDE_MODE_LABELS[value]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {modes.map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {OVERRIDE_MODE_LABELS[mode]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {draft.mode === "allow" && (
            <Select value={draft.scope ?? ""} disabled={!editable} onValueChange={(next) => onChange({ ...draft, scope: next as OverrideAllowScope, targetId: null })}>
              <SelectTrigger className="w-full sm:w-40" aria-label={`Scope for ${row.permission}`}>
                <SelectValue placeholder="Choose a scope">{(value: OverrideAllowScope) => (value ? SCOPE_LABELS[value] : "Choose a scope")}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {row.eligibility.allowScopes.map((scope) => (
                  <SelectItem key={scope} value={scope}>
                    {SCOPE_LABELS[scope]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {draft.mode === "allow" && isTargetedAllowScope(draft.scope) && (
            <Select value={draft.targetId ?? ""} disabled={!editable} onValueChange={(next) => onChange({ ...draft, targetId: String(next) })}>
              <SelectTrigger className="w-full sm:w-48" aria-label={`Which ${draft.scope} for ${row.permission}`}>
                <SelectValue placeholder={`Choose a ${SCOPE_LABELS[draft.scope!].toLowerCase()}`}>
                  {(value: string) => targetName(draft.scope, value, targets) ?? `Choose a ${SCOPE_LABELS[draft.scope!].toLowerCase()}`}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {targetsFor(draft.scope, targets).map((target) => (
                  <SelectItem key={target.id} value={target.id}>
                    {target.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      <div className="space-y-0.5 text-xs text-muted-foreground">
        {!locked && note && <p>{note}</p>}
        {draft.mode === "allow" && draft.scope && <p>{SCOPE_HINTS[draft.scope].replace("the role is assigned to", "chosen here")}</p>}
        {row.override && !changed && (
          <p>
            Set by {row.override.createdBy}: “{row.override.reason}”{row.noEffect && " · No effect currently: the roles already give the same."}
          </p>
        )}
        {draft.mode === "allow" && !draftComplete(draft) && <p className="text-destructive">Choose {draft.scope ? "where it applies" : "a scope"}.</p>}
      </div>
    </li>
  );
}

function HistoryList({ userId, timeZone }: { userId: string; timeZone: string }) {
  const { data, failure, reload } = useApiResource<UserPermissionHistoryResponse>(`/api/settings/users/${userId}/permissions/history`);
  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;
  if (data.items.length === 0) return <p className="p-3 text-sm text-muted-foreground">No individual permissions have been set for this user.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {data.items.map((item) => (
        <li key={item.id} className="space-y-1 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{item.permission}</span>
            <Badge variant={item.effect === "deny" ? "destructive" : "secondary"}>{describeDraft({ mode: item.effect, scope: item.scope }, item.target?.name)}</Badge>
            {item.revokedAt ? <Badge variant="outline">Ended</Badge> : <Badge>Active</Badge>}
          </div>
          <p className="text-xs text-muted-foreground">
            Set by {item.createdBy} on <span className="tabular-nums">{formatDateTime(item.createdAt, timeZone)}</span>: “{item.reason}”
          </p>
          {item.revokedAt && (
            <p className="text-xs text-muted-foreground">
              Ended by {item.revokedBy ?? "Unknown user"} on <span className="tabular-nums">{formatDateTime(item.revokedAt, timeZone)}</span>
              {item.revokeReason ? `: “${item.revokeReason}”` : ""}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

function ResetDialog({ name, onClose, onConfirm }: { name: string; onClose: () => void; onConfirm: (reason: string) => Promise<string | null> }) {
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setIsSubmitting(true);
    const error = await onConfirm(reason.trim());
    setIsSubmitting(false);
    if (error) setFormError(error);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Reset to inherited defaults?</DialogTitle>
            <DialogDescription>
              Every individual permission of {name} is removed and they get exactly what their roles give. The history is kept.
            </DialogDescription>
          </DialogHeader>
          <ReasonField id="reset-permissions-reason" value={reason} onChange={(next) => { setReason(next); setReasonMessage(undefined); }} error={reasonMessage} />
          {formError && <FormError message={formError} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={isSubmitting}>
              {isSubmitting ? "Resetting…" : "Reset permissions"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Settings → Users → ⋯ → User permissions (spec 78). One person's permissions: what their roles give (and which roles),
 * an individual Inherit / Allow / Deny per permission where the policy allows it, and the effective result. Two steps —
 * edit, then review the exact changes with the required reason — so nothing is saved by accident. The API decides
 * eligibility and authority and re-checks everything; these controls only offer what it said is possible. Mounted
 * fresh each time it opens.
 */
export function UserPermissionsSheet({ user, timeZone, onClose, onSaved }: { user: SettingsUser; timeZone: string; onClose: () => void; onSaved: () => void }) {
  const { data, failure, reload } = useApiResource<UserPermissionsResponse>(`/api/settings/users/${user.id}/permissions`);
  const [saved, setSaved] = useState<UserPermissionsResponse | null>(null);
  const view = saved ?? data;
  const [edits, setEdits] = useState<Record<string, PermissionDraft>>({});
  const [step, setStep] = useState<"edit" | "review" | "history">("edit");
  const [search, setSearch] = useState("");
  const [overridesOnly, setOverridesOnly] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<{ message: string; stale: boolean } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resetting, setResetting] = useState(false);

  const changes = useMemo(() => (view ? permissionChanges(view.permissions, edits) : []), [view, edits]);
  const incomplete = useMemo(() => Object.values(edits).some((draft) => !draftComplete(draft)), [edits]);
  const hasOverrides = Boolean(view?.permissions.some((row) => row.override));

  const grouped = useMemo(() => {
    if (!view) return [];
    const visible = view.permissions.filter(
      (row) => matchesPermission(row, search) && (!overridesOnly || row.override !== null || edits[row.permission] !== undefined),
    );
    return PERMISSION_CATEGORIES.map((category) => ({ category, rows: visible.filter((row) => row.category === category) })).filter((group) => group.rows.length > 0);
  }, [view, search, overridesOnly, edits]);

  function reloadFresh() {
    setSaved(null);
    setEdits({});
    setFormError(null);
    setStep("edit");
    reload();
  }

  function applyResponse(response: SaveUserPermissionsResponse, message: string) {
    setSaved(response);
    setEdits({});
    setReason("");
    setStep("edit");
    toast.success(message, {
      description: `${response.notified ? `${user.name} was notified. ` : ""}Recorded in the audit log. It applies on their next request.`,
    });
    onSaved();
  }

  function handleError(err: unknown): string {
    if (err instanceof ApiError && err.status === 404) {
      toast.error("This user no longer exists.");
      onSaved();
      onClose();
      return "This user no longer exists.";
    }
    const message = err instanceof ApiError ? err.message : "Something went wrong. Try again.";
    const stale = err instanceof ApiError && err.status === 409 && /Reload/.test(message);
    setFormError({ message, stale });
    toast.error(message);
    return message;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!view) return;
    if (step === "edit") {
      setFormError(null);
      setStep("review");
      return;
    }
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setFormError(null);
    setIsSubmitting(true);
    try {
      const response = await apiClient<SaveUserPermissionsResponse>(`/api/settings/users/${user.id}/permissions`, {
        method: "PUT",
        body: { reason: reason.trim(), fingerprint: view.fingerprint, changes },
      });
      applyResponse(response, `Permissions updated for ${user.name}`);
    } catch (err) {
      if (err instanceof ApiError && err.field === "reason") setReasonMessage(err.message);
      else handleError(err);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function confirmReset(resetReason: string): Promise<string | null> {
    if (!view) return null;
    try {
      const response = await apiClient<SaveUserPermissionsResponse>(`/api/settings/users/${user.id}/permissions/reset`, {
        method: "POST",
        body: { reason: resetReason, fingerprint: view.fingerprint },
      });
      setResetting(false);
      applyResponse(response, `${user.name} now has their role defaults`);
      return null;
    } catch (err) {
      const message = handleError(err);
      return message;
    }
  }

  const editable = Boolean(view?.editable);

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex flex-col overflow-y-auto sm:max-w-2xl">
        <form onSubmit={handleSubmit} className="flex h-full min-h-0 flex-col" noValidate>
          <SheetHeader>
            <SheetTitle>{step === "review" ? "Review changes" : step === "history" ? "Permission history" : "User permissions"}</SheetTitle>
            <SheetDescription>
              {step === "review"
                ? `${changes.length} ${changes.length === 1 ? "permission" : "permissions"} will change for ${user.name} only. Their roles stay as they are.`
                : "Individual permissions on top of this person's roles. Inherit keeps what the roles give; Allow adds; Deny removes."}
            </SheetDescription>
          </SheetHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-2">
            {failure ? (
              <FailureView failure={failure} onRetry={reload} />
            ) : !view ? (
              <LoadingState />
            ) : (
              <>
                {/* Who this is for */}
                <div className="space-y-2 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{view.user.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {view.user.email}
                        {view.user.employee ? ` · ${view.user.employee.code}` : " · no employee record"}
                      </p>
                    </div>
                    <Badge variant="outline" className="capitalize">
                      {view.user.status}
                    </Badge>
                  </div>
                  <ul className="flex flex-wrap gap-1.5" aria-label="Assigned roles">
                    {view.roles.length === 0 ? (
                      <li className="text-xs text-muted-foreground">No roles</li>
                    ) : (
                      view.roles.map((role) => (
                        <li key={role.id}>
                          <Badge variant="secondary" className="h-auto min-h-5 whitespace-normal">
                            {role.roleName}
                            {role.scope && <span className="font-normal opacity-80"> · {role.scope}</span>}
                          </Badge>
                        </li>
                      ))
                    )}
                  </ul>
                </div>

                {!editable && view.notEditableReason && (
                  <div className="flex gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
                    <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <p>{view.notEditableReason}</p>
                  </div>
                )}

                {step === "history" ? (
                  <HistoryList userId={user.id} timeZone={timeZone} />
                ) : step === "edit" ? (
                  <>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="relative w-full sm:w-64">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search permissions" aria-label="Search permissions" className="pl-8" />
                      </div>
                      <label className="flex items-center gap-2 text-sm">
                        <Switch checked={overridesOnly} onCheckedChange={(checked) => setOverridesOnly(Boolean(checked))} aria-label="Show individual settings only" />
                        Individual settings only
                      </label>
                    </div>

                    {grouped.length === 0 ? (
                      <p className="p-3 text-sm text-muted-foreground">No permissions match.</p>
                    ) : (
                      grouped.map((group) => (
                        <section key={group.category} className="space-y-2">
                          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{PERMISSION_CATEGORY_LABELS[group.category]}</h3>
                          <ul className="space-y-2">
                            {group.rows.map((row) => (
                              <PermissionRowEditor
                                key={row.permission}
                                row={row}
                                draft={edits[row.permission] ?? savedDraft(row)}
                                targets={view.targets}
                                editable={editable}
                                onChange={(draft) => setEdits((current) => ({ ...current, [row.permission]: draft }))}
                              />
                            ))}
                          </ul>
                        </section>
                      ))
                    )}
                  </>
                ) : (
                  <>
                    <ul className="divide-y rounded-lg border">
                      {changes.map((change) => {
                        const row = view.permissions.find((candidate) => candidate.permission === change.permission)!;
                        const from = savedDraft(row);
                        return (
                          <li key={change.permission} className="space-y-1 p-3">
                            <p className="text-sm font-medium">{row.description}</p>
                            <div className="flex flex-wrap items-center gap-1.5 text-sm">
                              <span className="font-mono text-xs text-muted-foreground">{change.permission}</span>
                              <Badge variant="outline">{describeDraft(from, row.override?.target?.name)}</Badge>
                              <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                              <Badge variant={change.mode === "deny" ? "destructive" : "secondary"}>
                                {describeDraft({ mode: change.mode, scope: change.scope ?? null }, targetName(change.scope ?? null, change.targetId ?? null, view.targets))}
                              </Badge>
                              <span className="text-xs text-muted-foreground">
                                Effective after saving: {previewScope(row.inherited.scope, { mode: change.mode, scope: change.scope ?? null, targetId: change.targetId ?? null })}
                              </span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                    <ReasonField id="user-permissions-reason" value={reason} onChange={(next) => { setReason(next); setReasonMessage(undefined); }} error={reasonMessage} />
                  </>
                )}

                {formError && <FormError message={formError.message} onReload={formError.stale ? reloadFresh : undefined} />}
              </>
            )}
          </div>

          <SheetFooter className="flex-row flex-wrap justify-between gap-2">
            <div className="flex gap-2">
              {step !== "history" ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setStep("history")} disabled={!view}>
                  <History /> History
                </Button>
              ) : (
                <Button type="button" variant="ghost" size="sm" onClick={() => setStep("edit")}>
                  Back to permissions
                </Button>
              )}
              {step === "edit" && editable && hasOverrides && (
                <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setResetting(true)}>
                  <RotateCcw /> Reset to inherited
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              {step === "review" ? (
                <>
                  <Button type="button" variant="outline" onClick={() => setStep("edit")} disabled={isSubmitting}>
                    Back
                  </Button>
                  <Button type="submit" disabled={isSubmitting || changes.length === 0}>
                    {isSubmitting ? "Saving…" : "Save changes"}
                  </Button>
                </>
              ) : step === "edit" ? (
                <>
                  <Button type="button" variant="outline" onClick={onClose}>
                    Close
                  </Button>
                  {editable && (
                    <Button type="submit" disabled={changes.length === 0 || incomplete}>
                      {changes.length === 0 ? "No changes" : `Review ${changes.length} ${changes.length === 1 ? "change" : "changes"}`}
                    </Button>
                  )}
                </>
              ) : null}
            </div>
          </SheetFooter>
        </form>
      </SheetContent>
      {resetting && view && <ResetDialog name={view.user.name} onClose={() => setResetting(false)} onConfirm={confirmReset} />}
    </Sheet>
  );
}
