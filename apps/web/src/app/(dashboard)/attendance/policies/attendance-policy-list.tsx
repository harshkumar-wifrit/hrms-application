"use client";

import { useEffect, useState } from "react";
import { FileText, MoreHorizontal, Plus } from "lucide-react";
import { toast } from "sonner";
import type { PolicyPreviewResponse, PolicyTypeDetail, PolicyVersionItem, SettingsAuditResponse } from "@hrms/shared";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { apiClient, ApiError } from "@/lib/api-client";
import { FailureView } from "@/app/(dashboard)/settings/failure-view";
import { PolicyVersionSheet } from "@/app/(dashboard)/settings/policy-version-sheet";
import { DeactivateDialog, DiscardDialog, STATE_STATUS } from "@/app/(dashboard)/settings/policies-tab";
import { Field } from "@/app/(dashboard)/settings/field";
import { ReasonField } from "@/app/(dashboard)/settings/reason-field";
import { reasonError } from "@/app/(dashboard)/settings/settings-format";
import { formatDateTimeIn } from "@/app/(dashboard)/settings/policy-format";
import {
  VERSION_STATE_LABELS,
  describeValue,
  formatDay,
  policyFields,
  versionDates,
  versionState,
  type PolicyField,
  type VersionState,
} from "@/app/(dashboard)/settings/policy-format";
import { isDurationField, minutesText, optionLabel, policyFieldSections } from "@/app/(dashboard)/settings/policy-attendance-view";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";

export type AttendancePolicyType = "attendance_rules" | "attendance_period" | "regularization";

type SheetState =
  | { kind: "new" }
  | { kind: "edit"; draft: PolicyVersionItem; reviewFirst: boolean }
  | { kind: "copy"; version: PolicyVersionItem }
  | { kind: "replace"; version: PolicyVersionItem };

type DialogState = { kind: "details" | "history" | "end" | "cancel" | "date" | "delete"; version: PolicyVersionItem };

type MenuItem = { key: string; label: string; onSelect: () => void };

const HISTORY_ACTION_LABELS: Record<string, string> = {
  "policy.draft_create": "Draft created",
  "policy.draft_update": "Draft edited",
  "policy.discard": "Draft deleted",
  "policy.publish": "Published",
  "policy.deactivate": "Ended",
  "policy.cancel": "Cancelled",
};

/**
 * One attendance policy type as a list (spec 50, policy lifecycle). Each row is a version; its three-dot menu offers only the
 * actions its state allows. Every change goes through the same policy API as Settings, and every dialog is centered.
 */
export function AttendancePolicyList({ type, timeZone }: { type: AttendancePolicyType; timeZone: string }) {
  const { data, failure, reload } = useApiResource<PolicyTypeDetail>(`/api/settings/policies/${type}`);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;

  const isPeriod = type === "attendance_period";
  const title = isPeriod ? "Attendance Period" : type === "regularization" ? "Regularization Rules" : "Attendance Rules";
  const addPolicy = () => setSheet({ kind: "new" });
  const hasDraftForCompany = data.versions.some((version) => version.status === "draft" && version.scopeType === "none");
  const close = () => setDialog(null);

  const menuFor = (version: PolicyVersionItem, state: VersionState): MenuItem[] => {
    const view: MenuItem = { key: "view", label: "View Details", onSelect: () => setDialog({ kind: "details", version }) };
    const history: MenuItem = { key: "history", label: "History", onSelect: () => setDialog({ kind: "history", version }) };
    const duplicate: MenuItem = { key: "duplicate", label: "Duplicate", onSelect: () => setSheet({ kind: "copy", version }) };
    switch (state) {
      case "draft":
        return [
          view,
          { key: "edit", label: "Edit", onSelect: () => setSheet({ kind: "edit", draft: version, reviewFirst: false }) },
          { key: "delete", label: "Delete", onSelect: () => setDialog({ kind: "delete", version }) },
          duplicate,
          history,
        ];
      case "upcoming":
        return [
          view,
          { key: "edit", label: "Edit", onSelect: () => setSheet({ kind: "replace", version }) },
          { key: "date", label: "Change Effective Date", onSelect: () => setDialog({ kind: "date", version }) },
          { key: "cancel", label: "Cancel", onSelect: () => setDialog({ kind: "cancel", version }) },
          duplicate,
          { key: "new-version", label: "New Version", onSelect: () => setSheet({ kind: "copy", version }) },
          history,
        ];
      case "active":
        return [
          view,
          { key: "edit", label: "Edit", onSelect: () => setSheet({ kind: "copy", version }) },
          duplicate,
          { key: "end", label: "End Policy", onSelect: () => setDialog({ kind: "end", version }) },
          history,
        ];
      case "ended":
        return [view, duplicate, { key: "rollback", label: "Rollback", onSelect: () => setSheet({ kind: "copy", version }) }, history];
      case "cancelled":
        return [view, duplicate, history];
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <Button onClick={addPolicy}>
          <Plus className="size-4" />
          Add Policy
        </Button>
      </div>

      {hasDraftForCompany && (
        <p className="text-sm text-muted-foreground">A draft is waiting. Publish or delete it before starting another.</p>
      )}

      {data.versions.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No policies yet"
          description="The built-in defaults apply until you add one."
          action={{ label: "Add Policy", onClick: addPolicy }}
        />
      ) : (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Policy Name</TableHead>
                {isPeriod ? (
                  <>
                    <TableHead>Apply To</TableHead>
                    <TableHead>Cycle Start</TableHead>
                    <TableHead>Lock After Days</TableHead>
                  </>
                ) : (
                  <TableHead>Apply To</TableHead>
                )}
                <TableHead>Effective From</TableHead>
                <TableHead>Effective To</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-16 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.versions.map((version) => {
                const state = versionState(version, data.today);
                const dates = versionDates(version);
                const policyName = typeof version.config.policyName === "string" && version.config.policyName ? version.config.policyName : version.summary;
                const items = menuFor(version, state);
                return (
                  <TableRow key={version.id}>
                    <TableCell className="font-medium">{policyName}</TableCell>
                    <TableCell>{version.scopeLabel}</TableCell>
                    {isPeriod && (
                      <>
                        <TableCell>Day {String(version.config.cycleStartDay ?? "—")}</TableCell>
                        <TableCell>{String(version.config.lockAfterDays ?? "—")} days</TableCell>
                      </>
                    )}
                    <TableCell className="tabular-nums">{dates.from}</TableCell>
                    <TableCell className="tabular-nums">{dates.to}</TableCell>
                    <TableCell>
                      {state === "ended" ? (
                        <Badge variant="outline">{VERSION_STATE_LABELS[state]}</Badge>
                      ) : (
                        <StatusBadge status={STATE_STATUS[state]} label={VERSION_STATE_LABELS[state]} />
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${policyName}`} />}>
                          <MoreHorizontal className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {items.map((item) => (
                            <DropdownMenuItem key={item.key} onClick={item.onSelect}>
                              {item.label}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {!isPeriod && <HowAttendanceIsCalculated />}

      {sheet && (
        <PolicyVersionSheet
          key={sheet.kind === "edit" ? `edit-${sheet.draft.id}` : sheet.kind === "copy" ? `copy-${sheet.version.id}` : sheet.kind === "replace" ? `replace-${sheet.version.id}` : "new"}
          detail={data}
          draft={sheet.kind === "edit" ? sheet.draft : undefined}
          copyFrom={sheet.kind === "copy" ? sheet.version : undefined}
          replacing={sheet.kind === "replace" ? sheet.version : undefined}
          reviewFirst={sheet.kind === "edit" && sheet.reviewFirst}
          onClose={() => setSheet(null)}
          onSaved={reload}
        />
      )}

      {dialog?.kind === "details" && <DetailsDialog detail={data} version={dialog.version} onClose={close} />}
      {dialog?.kind === "history" && <HistoryDialog version={dialog.version} timeZone={timeZone} onClose={close} />}
      {dialog?.kind === "delete" && <DiscardDialog version={dialog.version} onClose={close} onDone={reload} />}
      {dialog?.kind === "end" && <DeactivateDialog version={dialog.version} today={data.today} impact onClose={close} onDone={reload} />}
      {dialog?.kind === "cancel" && <CancelDialog version={dialog.version} onClose={close} onDone={reload} />}
      {dialog?.kind === "date" && <ChangeDateDialog detail={data} version={dialog.version} onClose={close} onDone={reload} />}
    </div>
  );
}

/** Read-only settings of one version, in plain words. Database ids, raw JSON and internal values are never shown. */
function DetailsDialog({ detail, version, onClose }: { detail: PolicyTypeDetail; version: PolicyVersionItem; onClose: () => void }) {
  const type = detail.type.type;
  const state = versionState(version, detail.today);
  const dates = versionDates(version);
  const sections = policyFieldSections(type, policyFields(detail.jsonSchema));

  const general: Array<[string, string]> = [
    ["Policy Name", String(version.config.policyName ?? "")],
    ["Apply To", version.scopeLabel],
    ["Effective From", dates.from],
    ["Effective To", dates.to],
    ["Status", VERSION_STATE_LABELS[state]],
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]">
        <DialogHeader className="shrink-0 gap-1 border-b px-6 py-4 pr-12">
          <DialogTitle>{String(version.config.policyName ?? "Policy details")}</DialogTitle>
          <DialogDescription>{detail.type.label}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
          <DetailList rows={general} />
          {sections.map((section) => (
            <section key={section.title ?? "settings"} className="space-y-3">
              {section.title && <h3 className="border-b pb-2 text-sm font-semibold">{section.title}</h3>}
              <DetailList
                rows={section.fields
                  .filter((field) => field.name !== "policyName")
                  .map((field) => [field.label, describeSetting(type, field, version.config[field.name])])}
              />
            </section>
          ))}
        </div>
        <div className="flex shrink-0 justify-end border-t bg-muted/50 px-6 py-4">
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DetailList({ rows }: { rows: Array<[string, string]> }) {
  return (
    <dl className="divide-y rounded-lg border text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="grid gap-1 p-3 sm:grid-cols-[12rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function describeSetting(type: string, field: PolicyField, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (field.kind === "boolean") return value === true ? "Yes" : "No";
  if (field.kind === "multi-choice") return Array.isArray(value) && value.length ? value.map((item) => optionLabel(String(item), field.name)).join(", ") : "None";
  if (field.kind === "choice") return optionLabel(String(value), field.name);
  if (isDurationField(type, field.name)) return minutesText(value);
  if (field.name === "halfDayIfLateBeyondMinutes" || field.name === "flexibleArrivalHalfDayCutoffMinutes") return `${describeValue(value)} min`;
  return describeValue(value);
}

/** The audit trail of one version: who did what, when, and why. Needs audit access; without it the version's own facts show. */
function HistoryDialog({ version, timeZone, onClose }: { version: PolicyVersionItem; timeZone: string; onClose: () => void }) {
  const [entries, setEntries] = useState<SettingsAuditResponse["items"] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    let ignore = false;
    apiClient<SettingsAuditResponse>(`/api/settings/audit?recordType=PolicyVersion&recordId=${encodeURIComponent(version.id)}`)
      .then((result) => {
        if (!ignore) setEntries(result.items);
      })
      .catch((err) => {
        if (!ignore) setFailed(err instanceof ApiError && err.status === 403 ? "History is shown to people with audit access." : "The history could not be loaded.");
      });
    return () => {
      ignore = true;
    };
  }, [version.id]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]">
        <DialogHeader className="shrink-0 gap-1 border-b px-6 py-4 pr-12">
          <DialogTitle>History</DialogTitle>
          <DialogDescription>Version {version.version} · created by {version.createdBy}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5 text-sm">
          <p className="text-muted-foreground">Reason given: {version.changeReason}</p>
          {failed && <p className="rounded-lg border p-3 text-muted-foreground">{failed}</p>}
          {!failed && !entries && <p className="text-muted-foreground">Loading history…</p>}
          {entries && entries.length === 0 && <p className="text-muted-foreground">No history recorded yet.</p>}
          {entries && entries.length > 0 && (
            <ol className="space-y-2">
              {entries.map((entry) => (
                <li key={entry.id} className="rounded-lg border p-3">
                  <p className="font-medium">{HISTORY_ACTION_LABELS[entry.action] ?? "Changed"}</p>
                  <p className="text-muted-foreground">
                    {entry.actor} · {formatDateTimeIn(entry.createdAt, timeZone)}
                  </p>
                  {entry.reason && <p className="mt-1">Reason: {entry.reason}</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="flex shrink-0 justify-end border-t bg-muted/50 px-6 py-4">
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Withdraws a scheduled version. Its row and history stay; it stops occupying dates. */
function CancelDialog({ version, onClose, onDone }: { version: PolicyVersionItem; onClose: () => void; onDone: () => void }) {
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

/**
 * Moves a scheduled version to another start date, keeping its settings. Uses the same replacement as Edit, so the original is
 * cancelled and kept. The check shows what the new date does to the timeline before anything changes.
 */
function ChangeDateDialog({ detail, version, onClose, onDone }: { detail: PolicyTypeDetail; version: PolicyVersionItem; onClose: () => void; onDone: () => void }) {
  const [effectiveFrom, setEffectiveFrom] = useState(version.effectiveFrom);
  const [reason, setReason] = useState("");
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [dateMessage, setDateMessage] = useState<string | undefined>();
  const [check, setCheck] = useState<PolicyPreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function runCheck() {
    setError(null);
    setDateMessage(undefined);
    setIsSubmitting(true);
    try {
      const result = await apiClient<PolicyPreviewResponse>(`/api/settings/policies/${detail.type.type}/preview`, {
        method: "POST",
        body: { scopeType: version.scopeType, scopeId: version.scopeId, effectiveFrom, config: version.config, replacingId: version.id },
      });
      setCheck(result);
    } catch (err) {
      if (err instanceof ApiError && err.field === "effectiveFrom") setDateMessage(err.message);
      else setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleChange() {
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setError(null);
    setIsSubmitting(true);
    try {
      await apiClient(`/api/settings/policies/versions/${version.id}/replace`, {
        method: "POST",
        body: { effectiveFrom, config: version.config, changeReason: reason.trim() },
      });
      toast.success(`Version ${version.version} now starts ${formatDay(effectiveFrom)}`, { description: "The earlier date is kept in the history. Recorded in the audit log." });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field === "changeReason") setReasonMessage(err.message);
      else if (err instanceof ApiError && err.field === "effectiveFrom") setDateMessage(err.message);
      else setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[560px]">
        <DialogHeader className="shrink-0 gap-1 border-b px-6 py-4 pr-12">
          <DialogTitle>Change Effective Date</DialogTitle>
          <DialogDescription>Version {version.version} · {String(version.config.policyName ?? "")}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
          <Field id="policy-date-from" label="Effective Date" error={dateMessage}>
            <Input
              id="policy-date-from"
              type="date"
              value={effectiveFrom}
              onChange={(event) => {
                setEffectiveFrom(event.target.value);
                setCheck(null);
                setDateMessage(undefined);
              }}
            />
          </Field>
          <ReasonField id="policy-date-reason" value={reason} onChange={setReason} error={reasonMessage} hint="Required. Recorded in the audit log." />
          {check && (
            <div className="space-y-2 rounded-lg border p-3 text-sm">
              <p>Takes effect {formatDay(check.effectiveFrom)}. Ends {check.endsOn ? formatDay(check.endsOn) : "Ongoing"}.</p>
              {check.issues.length > 0 && (
                <ul role="alert" className="list-disc space-y-1 pl-5 text-destructive">
                  {check.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t bg-muted/50 px-6 py-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="button" variant="secondary" onClick={() => void runCheck()} disabled={isSubmitting || !effectiveFrom}>
            Check
          </Button>
          <Button type="button" onClick={() => void handleChange()} disabled={isSubmitting || !check || !check.canPublish}>
            {isSubmitting ? "Saving…" : "Change Date"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** How the day is decided, moved here from Settings → Policies with the attendance rules. */
function HowAttendanceIsCalculated() {
  return (
    <details className="rounded-lg border px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium">How Attendance Is Calculated</summary>
      <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Approved HR correction</li>
        <li>Approved leave over absence, including partial-day leave</li>
        <li>Holiday or weekly off over working-day rules</li>
        <li>Attendance punches, breaks, late arrival, early exit and hours</li>
      </ol>
    </details>
  );
}
