"use client";

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, CircleAlert, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { AttendancePeriodPreview, PolicyPreviewResponse, PolicyTypeDetail, PolicyVersionItem, PolicyVersionResponse } from "@hrms/shared";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { Field } from "./field";
import {
  buildConfig,
  configFieldOf,
  describeValue,
  formatDay,
  labelOfField,
  nextMonthStart,
  parseScopeValue,
  policyFields,
  scopeChoices,
  scopeValue,
  startingConfig,
  toFormValues,
  versionState,
  type PolicyFormValues,
  type PolicyField,
} from "./policy-format";
import { ReasonField } from "./reason-field";
import { LeaveRuleEditor, type LeaveConfig } from "./leave-rule-editor";
import { reasonError } from "./settings-format";
import {
  ATTENDANCE_NOUN,
  isAttendancePolicyType,
  isDurationField,
  isVisiblePolicyField,
  minutesText,
  optionLabel,
  policyFieldSections,
} from "./policy-attendance-view";

type Busy = "preview" | "draft" | "publish" | null;

/**
 * Write a new version of a policy (spec 33): choose where it applies and from when, fill in the type's settings (the form is
 * built from the type's own schema), then review exactly what changes and say why — and either keep it as a draft or publish it.
 * Opened on a draft it edits that draft; the scope of a draft never changes. Mounted fresh each time it opens.
 * Attendance policies (spec 50) open in a centered dialog with an unsaved-changes guard; every other policy type keeps
 * its side sheet.
 */
export function PolicyVersionSheet({
  detail,
  draft,
  copyFrom,
  replacing,
  reviewFirst = false,
  onClose,
  onSaved,
}: {
  detail: PolicyTypeDetail;
  draft?: PolicyVersionItem;
  /** Starts a new draft with another version's scope and config, but no inherited reason or dates. */
  copyFrom?: PolicyVersionItem;
  /**
   * A scheduled (upcoming) version being corrected. Publishing cancels it and publishes the new settings and date in one step,
   * so the original stays in the history. Its scope is fixed, as a draft's is.
   */
  replacing?: PolicyVersionItem;
  /** Open straight on the review step (Publish on a draft in the timeline). */
  reviewFirst?: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const fields = useMemo(() => policyFields(detail.jsonSchema), [detail.jsonSchema]);
  const choices = useMemo(() => scopeChoices(detail), [detail]);
  const typeName = detail.type.label;
  const attendance = isAttendancePolicyType(detail.type.type);
  const noun = ATTENDANCE_NOUN[detail.type.type] ?? typeName;

  const [scope, setScope] = useState(() => {
    const source = draft ?? copyFrom ?? replacing;
    return source ? scopeValue(source.scopeType, source.scopeId) : "none";
  });
  const [effectiveFrom, setEffectiveFrom] = useState(draft?.effectiveFrom ?? replacing?.effectiveFrom ?? nextMonthStart(detail.today));
  const [values, setValues] = useState<PolicyFormValues>(() => toFormValues(fields, draft?.config ?? replacing?.config ?? copyFrom?.config ?? startingConfig(detail, "none")));
  const leave = detail.type.type === "leave_rules";
  const [leaveConfig, setLeaveConfig] = useState<LeaveConfig>(() => (draft?.config ?? replacing?.config ?? copyFrom?.config ?? detail.defaults) as LeaveConfig);
  const [reason, setReason] = useState(draft?.changeReason ?? "");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [preview, setPreview] = useState<PolicyPreviewResponse | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [dateError, setDateError] = useState<string | undefined>();
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  // Set once a draft exists on the server, so a second click edits it instead of creating another.
  const [draftId, setDraftId] = useState<string | null>(draft?.id ?? null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [saved, setSaved] = useState(false);

  const { scopeType, scopeId } = parseScopeValue(scope);
  const config = (): Record<string, unknown> => leave ? leaveConfig as unknown as Record<string, unknown> : buildConfig(detail.jsonSchema, fields, values);

  // What the form held when it opened. Anything different from it is unsaved (attendance pages warn before leaving).
  const snapshot = JSON.stringify({ scope, effectiveFrom, values, leaveConfig, reason });
  const [initialSnapshot] = useState(snapshot);
  const dirty = !saved && snapshot !== initialSnapshot;

  useEffect(() => {
    if (!(attendance || leave) || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [attendance, leave, dirty]);

  /** Server errors about one setting land under its input; everything else is the form's sentence. */
  function showServerError(err: unknown): void {
    if (!(err instanceof ApiError)) {
      setFormError("Something went wrong. Try again.");
      return;
    }
    const setting = configFieldOf(err.field);
    if (setting) {
      setFieldErrors({ [setting]: err.message });
      setStep("edit");
    } else if (err.field === "effectiveFrom") {
      setDateError(err.message);
    } else if (err.field === "changeReason") {
      setReasonMessage(err.message);
    } else {
      setFormError(err.message);
    }
  }

  async function runPreview(): Promise<boolean> {
    setBusy("preview");
    setFormError(null);
    setFieldErrors({});
    setDateError(undefined);
    try {
      const result = await apiClient<PolicyPreviewResponse>(`/api/settings/policies/${detail.type.type}/preview`, {
        method: "POST",
        body: { scopeType, scopeId, effectiveFrom, config: config(), replacingId: replacing?.id ?? null },
      });
      setPreview(result);
      setStep("review");
      return true;
    } catch (err) {
      showServerError(err);
      return false;
    } finally {
      setBusy(null);
    }
  }

  // "Publish" on a draft opens here already on the review step, so the preview is fetched as the sheet opens.
  useEffect(() => {
    if (!reviewFirst) return;
    let ignore = false;
    apiClient<PolicyPreviewResponse>(`/api/settings/policies/${detail.type.type}/preview`, {
      method: "POST",
      body: { scopeType, scopeId, effectiveFrom, config: config(), replacingId: replacing?.id ?? null },
    })
      .then((result) => {
        if (ignore) return;
        setPreview(result);
        setStep("review");
      })
      .catch((err) => {
        if (!ignore) showServerError(err);
      });
    return () => {
      ignore = true;
    };
    // Runs once, on open: the sheet is mounted fresh for each draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Creates the draft, or saves the edits to the one already made. */
  async function saveDraft(): Promise<string> {
    const body = { effectiveFrom, config: config(), changeReason: reason.trim() };
    if (draftId) {
      await apiClient<PolicyVersionResponse>(`/api/settings/policies/versions/${draftId}`, { method: "PATCH", body });
      return draftId;
    }
    const created = await apiClient<PolicyVersionResponse>(`/api/settings/policies/${detail.type.type}/drafts`, {
      method: "POST",
      body: { scopeType, scopeId, ...body },
    });
    setDraftId(created.item.id);
    return created.item.id;
  }

  async function submit(action: "draft" | "publish") {
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message) return;
    setFormError(null);
    setBusy(action);

    try {
      if (replacing) {
        const corrected = await apiClient<PolicyVersionResponse>(`/api/settings/policies/versions/${replacing.id}/replace`, {
          method: "POST",
          body: { effectiveFrom, config: config(), changeReason: reason.trim() },
        });
        toast.success(`Version ${replacing.version} replaced by version ${corrected.item.version}`, {
          description: `Takes effect ${formatDay(corrected.item.effectiveFrom)}. The original stays in the history. Recorded in the audit log.`,
        });
        setSaved(true);
        onSaved();
        onClose();
        return;
      }
      const id = await saveDraft();
      if (action === "publish") {
        const published = await apiClient<PolicyVersionResponse>(`/api/settings/policies/versions/${id}/publish`, { method: "POST" });
        toast.success(`${typeName} version ${published.item.version} published`, {
          description: `Takes effect ${formatDay(published.item.effectiveFrom)}. Recorded in the audit log.`,
        });
      } else {
        toast.success("Draft saved", { description: "It has no effect until it is published." });
      }
      setSaved(true);
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This draft no longer exists.");
        onSaved();
        onClose();
      } else {
        showServerError(err);
      }
    } finally {
      setBusy(null);
    }
  }

  function close() {
    // A publish that was refused leaves its draft behind; the timeline should show it.
    if (draftId && !draft) onSaved();
    onClose();
  }

  /** Attendance pages ask before leaving with unsaved changes; the sheet closes as before. */
  function requestClose() {
    if (dirty) setLeaveOpen(true);
    else close();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === "edit") {
      if (!effectiveFrom) {
        setDateError("Choose the date this takes effect");
        return;
      }
      void runPreview();
    }
  }

  /** Loads the starter example. Entered values are replaced only after the person confirms. */
  function loadExample() {
    if (dirty && !window.confirm("Replace what you have entered with the example?")) return;
    setValues((current) => ({
      ...current,
      policyName: "30-Minute Arrival Compensation Example",
      description: "For a 09:30–17:30 shift. Same-day checkout extends by arrival delay; arrival after 10:00 AM reaches the half-day cutoff.",
      fullDayMinutes: "480",
      halfDayMinutes: "240",
      lateGraceMinutes: "10",
      halfDayIfLateBeyondMinutes: "30",
      earlyExitGraceMinutes: "10",
      flexibleArrivalEnabled: true,
      flexibleArrivalMaxMinutes: "30",
      flexibleArrivalSameDayRequired: true,
      flexibleArrivalExtendCheckout: true,
      flexibleArrivalHalfDayCutoffMinutes: "30",
      incompleteCompensationAction: "standard_rules",
      breakMode: "fixed",
      weeklyOffMode: "fixed_weekdays",
      weeklyOffDays: ["sunday"],
      monthlyOffPatterns: [],
      roundingMode: "none",
      roundingIntervalMinutes: "1",
    }));
    setFieldErrors({});
  }

  const isDraftEdit = Boolean(draft);
  const isReplacing = Boolean(replacing);
  const working = busy !== null;
  const visibleFields = fields.filter((field) => isVisiblePolicyField(detail.type.type, field.name, values));
  const sections = policyFieldSections(detail.type.type, visibleFields);

  const scopeLabel = attendance ? "Apply To" : "Applies to";
  const dateLabel = attendance ? "Effective Date" : "Takes effect on";
  const scopeField = (
    <Field key="scope" id="pv-scope" label={scopeLabel} hint={isDraftEdit || isReplacing ? "This version keeps the scope it was started with." : undefined}>
      <Select
        value={scope}
        disabled={isDraftEdit || isReplacing || choices.length === 1}
        onValueChange={(next) => {
          const nextScope = String(next);
          setScope(nextScope);
          setValues(toFormValues(fields, startingConfig(detail, nextScope)));
          if (leave) setLeaveConfig(startingConfig(detail, nextScope) as unknown as LeaveConfig);
          setFieldErrors({});
        }}
      >
        <SelectTrigger id="pv-scope" className="w-full">
          <SelectValue>{(value: string) => choices.find((choice) => choice.value === value)?.label ?? "Whole company"}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
  const dateField = (
    <Field
      key="date"
      id="pv-from"
      label={dateLabel}
      hint={attendance ? undefined : "The first day this version is in force. The version before it ends the day before."}
      error={dateError}
    >
      <Input
        id="pv-from"
        type="date"
        value={effectiveFrom}
        onChange={(event) => {
          setEffectiveFrom(event.target.value);
          setDateError(undefined);
        }}
        aria-invalid={Boolean(dateError)}
        aria-describedby={dateError ? "pv-from-error" : undefined}
      />
    </Field>
  );

  const renderField = (field: PolicyField) => {
    const id = `pv-${field.name}`;
    const error = fieldErrors[field.name];
    const value = values[field.name];
    const set = (next: string | boolean | string[]) => {
      setValues((current) => ({ ...current, [field.name]: next }));
      setFieldErrors((current) => ({ ...current, [field.name]: "" }));
    };
    const wide = attendance && (field.kind === "boolean" || field.kind === "multi-choice" || field.name === "description");

    if (field.kind === "boolean") {
      return (
        <div key={field.name} className={`flex items-center justify-between gap-3 ${wide ? "md:col-span-2" : ""}`}>
          <div>
            <label htmlFor={id} className="text-sm font-medium">
              {field.label}
            </label>
            {field.description && <p className="text-xs text-muted-foreground">{field.description}</p>}
          </div>
          <Switch id={id} checked={value === true} onCheckedChange={(checked) => set(checked)} />
        </div>
      );
    }

    if (field.kind === "multi-choice") {
      const selected = Array.isArray(value) ? value : [];
      return (
        <div key={field.name} className={wide ? "md:col-span-2" : undefined}>
          <Field id={id} label={field.label} hint={field.description ?? undefined} error={error || undefined}>
            <div className={`grid gap-2 ${field.options.length > 10 ? "max-h-52 grid-cols-2 overflow-y-auto pr-1 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-4"}`}>
              {field.options.map((option) => {
                const pressed = selected.includes(option);
                return (
                  <Button
                    key={option}
                    type="button"
                    size="sm"
                    variant={pressed ? "secondary" : "outline"}
                    aria-pressed={pressed}
                    onClick={() => set(pressed ? selected.filter((value) => value !== option) : [...selected, option])}
                  >
                    {optionLabel(option, field.name)}
                  </Button>
                );
              })}
            </div>
          </Field>
        </div>
      );
    }

    return (
      <div key={field.name} className={wide ? "md:col-span-2" : undefined}>
        <Field id={id} label={field.label} hint={field.description ?? undefined} error={error || undefined}>
          {field.kind === "choice" ? (
            <Select value={String(value ?? "")} onValueChange={(next) => set(String(next))}>
              <SelectTrigger id={id} className="w-full" aria-invalid={Boolean(error)}>
                <SelectValue>{(selected: string) => optionLabel(selected, field.name)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {field.options.map((option) => (
                  <SelectItem key={option} value={option}>
                    {optionLabel(option, field.name)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : isDurationField(detail.type.type, field.name) ? (
            <DurationInputs id={id} label={field.label} value={String(value ?? "")} set={set} />
          ) : (
            <Input
              id={id}
              type={field.kind === "integer" || field.kind === "number" ? "number" : "text"}
              value={String(value ?? "")}
              onChange={(event) => set(event.target.value)}
              inputMode={field.kind === "text" ? undefined : "numeric"}
              min={field.min ?? undefined}
              max={field.max ?? undefined}
              step={field.kind === "integer" ? 1 : undefined}
              maxLength={field.maxLength ?? undefined}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-error` : undefined}
            />
          )}
        </Field>
      </div>
    );
  };

  /** Attendance General: name, where it applies, from when, then the description. */
  const generalNodes = (sectionFields: PolicyField[]): ReactNode[] => {
    const named = (name: string) => {
      const field = sectionFields.find((candidate) => candidate.name === name);
      return field ? renderField(field) : null;
    };
    return [named("policyName"), scopeField, dateField, named("description")];
  };

  const sectionNodes = sections.map((section) => {
    const general = attendance && section.title === "General";
    return (
      <section key={section.title ?? "settings"} className={attendance ? "space-y-4" : "space-y-3"}>
        {section.title && <h3 className={attendance ? "border-b pb-2 text-sm font-semibold" : "text-sm font-semibold"}>{section.title}</h3>}
        <div className={attendance ? "grid gap-x-6 gap-y-5 md:grid-cols-2" : "space-y-4"}>
          {general ? generalNodes(section.fields) : section.fields.map(renderField)}
        </div>
      </section>
    );
  });

  const editBody = leave ? (
    <div className="space-y-5">{scopeField}{dateField}<LeaveRuleEditor value={leaveConfig} onChange={(next) => { setLeaveConfig(next); setFieldErrors({}); }} errors={fieldErrors} /><ReasonField id="pv-reason" value={reason} onChange={setReason} error={reasonMessage} hint="Required. Kept with this version and in the audit log." /></div>
  ) : attendance ? (
    <>
      {detail.type.type === "attendance_rules" && !isDraftEdit && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/40 p-3">
          <p className="text-sm text-muted-foreground">Optional: a 09:30–17:30 shift with a 30-minute flexible arrival window.</p>
          <div className="flex items-center gap-3 text-sm">
            <Button type="button" size="sm" variant="outline" onClick={loadExample}>
              Load template
            </Button>
          </div>
        </div>
      )}
      {sectionNodes}
      {/* Save Draft works from this step, so the reason is asked here as well as on review. */}
      <ReasonField
        id="pv-reason"
        value={reason}
        onChange={(next) => {
          setReason(next);
          setReasonMessage(undefined);
        }}
        error={reasonMessage}
        hint="Required. Kept with this version and in the audit log."
      />
    </>
  ) : (
    <>
      {scopeField}
      {dateField}
      <div className="space-y-5 rounded-lg border p-3">{sectionNodes}</div>
    </>
  );

  const reviewBody = preview && (
    <>
      <PreviewPanel
        preview={preview}
        schema={detail.jsonSchema}
        policyType={detail.type.type}
        config={config()}
        attendance={attendance}
      />

      <ReasonField
        id="pv-reason"
        value={reason}
        onChange={(next) => {
          setReason(next);
          setReasonMessage(undefined);
        }}
        error={reasonMessage}
        hint="Required. Kept with this version and in the audit log."
      />
    </>
  );

  const content = (
    <>
      {step === "edit" ? editBody : reviewBody}

      {step === "review" && !preview && !formError && <p className="text-sm text-muted-foreground">Preparing the preview…</p>}

      {formError && (
        <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <p>{formError}</p>
        </div>
      )}
    </>
  );

  // Attendance dialogs use the plain names: Create / Edit, New Policy Version once a version exists, Duplicate or Rollback when copying.
  const hasPublished = detail.versions.some((version) => version.status !== "draft");
  const attendanceHeading = isReplacing
    ? "Edit Upcoming Policy"
    : isDraftEdit
    ? `Edit ${noun}`
    : copyFrom
      ? versionState(copyFrom, detail.today) === "ended" ? "Rollback Policy" : "Duplicate Policy"
      : hasPublished ? "New Policy Version" : `Create ${noun}`;
  const heading =
    step === "review"
      ? attendance ? "Review and Publish" : "Review and publish"
      : attendance
        ? attendanceHeading
        : isDraftEdit ? `Edit draft of ${typeName}` : copyFrom ? `New version based on version ${copyFrom.version}` : `New version of ${typeName}`;
  const description: string | null =
    step === "review"
      ? "Nothing changes until you publish. Earlier dates keep reading the version that was in force then."
      : attendance
        ? isReplacing ? `Replaces version ${replacing?.version}, which has not started. That version is cancelled and kept in the history.` : copyFrom ? `Copied from version ${copyFrom.version}. Nothing changes until you save or publish.` : null
        : "A new version never rewrites an earlier one: it takes over from the date you choose.";

  if (attendance || leave) {
    // Centered dialog: the header and footer stay put, and only the form body scrolls inside the available height.
    const width = detail.type.type === "attendance_rules" || leave ? "sm:max-w-[880px]" : "sm:max-w-[560px]";
    return (
      <>
        <Dialog open onOpenChange={(open) => !open && !working && requestClose()}>
          <DialogContent className={cn("flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0", width)}>
            <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col" noValidate>
              <DialogHeader className="shrink-0 gap-1 border-b px-6 py-4 pr-12">
                <DialogTitle>{heading}</DialogTitle>
                {description && <DialogDescription>{description}</DialogDescription>}
              </DialogHeader>

              <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">{content}</div>

              <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t bg-muted/50 px-6 py-4">
                {step === "edit" ? (
                  <>
                    <Button type="button" variant="outline" onClick={requestClose} disabled={working}>
                      Cancel
                    </Button>
                    {!isReplacing && (
                      <Button type="button" variant="secondary" onClick={() => void submit("draft")} disabled={working}>
                        {busy === "draft" ? "Saving…" : "Save Draft"}
                      </Button>
                    )}
                    <Button type="submit" disabled={working}>
                      {busy === "preview" ? "Checking…" : "Preview"}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button type="button" variant="outline" onClick={() => setStep("edit")} disabled={working}>
                      Back to Edit
                    </Button>
                    {!isReplacing && (
                      <Button type="button" variant="secondary" onClick={() => void submit("draft")} disabled={working || !preview}>
                        {busy === "draft" ? "Saving…" : "Save Draft"}
                      </Button>
                    )}
                    <Button type="button" onClick={() => void submit("publish")} disabled={working || !preview || !preview.canPublish}>
                      {busy === "publish" ? "Publishing…" : isReplacing ? "Replace Version" : "Publish"}
                    </Button>
                  </>
                )}
              </div>
            </form>
          </DialogContent>
        </Dialog>

        <AlertDialog open={leaveOpen} onOpenChange={(open) => !open && setLeaveOpen(false)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
              <AlertDialogDescription>Your changes to this {noun.toLowerCase()} will be lost.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <Button variant="destructive" onClick={() => { setLeaveOpen(false); close(); }}>
                Discard changes
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }

  return (
    <Sheet open onOpenChange={(open) => !open && !working && close()}>
      <SheetContent className="flex flex-col overflow-y-auto sm:max-w-xl">
        <form onSubmit={handleSubmit} className="flex h-full min-h-0 flex-col" noValidate>
          <SheetHeader>
            <SheetTitle>{heading}</SheetTitle>
            <SheetDescription>{description}</SheetDescription>
          </SheetHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-2">{content}</div>

          <SheetFooter className="flex-row flex-wrap justify-end gap-2">
            {step === "edit" ? (
              <>
                <Button type="button" variant="outline" onClick={close} disabled={working}>
                  Cancel
                </Button>
                <Button type="submit" disabled={working}>
                  {busy === "preview" ? "Checking…" : "Preview changes"}
                </Button>
              </>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => setStep("edit")} disabled={working}>
                  Back
                </Button>
                <Button type="button" variant="secondary" onClick={() => void submit("draft")} disabled={working || !preview}>
                  {busy === "draft" ? "Saving…" : "Save as draft"}
                </Button>
                <Button type="button" onClick={() => void submit("publish")} disabled={working || !preview || !preview.canPublish}>
                  {busy === "publish" ? "Publishing…" : "Publish"}
                </Button>
              </>
            )}
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function DurationInputs({ id, label, value, set }: { id: string; label: string; value: string; set: (value: string) => void }) {
  const total = Number(value);
  const hours = value === "" || !Number.isFinite(total) ? "" : String(Math.floor(total / 60));
  const minutes = value === "" || !Number.isFinite(total) ? "" : String(total % 60);
  const update = (part: "hours" | "minutes", next: string) => {
    const nextHours = part === "hours" ? next : hours;
    const nextMinutes = part === "minutes" ? next : minutes;
    if (nextHours === "" && nextMinutes === "") {
      set("");
      return;
    }
    set(String(Number(nextHours || 0) * 60 + Number(nextMinutes || 0)));
  };
  return (
    <div className="flex max-w-xs items-center gap-2">
      <Input id={id} type="number" min={0} max={24} step={1} inputMode="numeric" aria-label={`${label} hours`} value={hours} onChange={(event) => update("hours", event.target.value)} />
      <span className="text-sm text-muted-foreground">hours</span>
      <Input type="number" min={0} max={59} step={1} inputMode="numeric" aria-label={`${label} minutes`} value={minutes} onChange={(event) => update("minutes", event.target.value)} />
      <span className="text-sm text-muted-foreground">min</span>
    </div>
  );
}

/** The cycle change as the server computes it from the policy timeline: transition, next period, lock date. Display only. */
function CyclePreview({ cycle, effectiveFrom }: { cycle: AttendancePeriodPreview; effectiveFrom: string }) {
  const range = (period: { start: string; end: string }) => `${formatDay(period.start)} – ${formatDay(period.end)}`;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border p-3 text-sm">
        <dt className="text-muted-foreground">Current cycle</dt>
        <dd className="font-medium">Day {cycle.currentCycleStartDay}</dd>
        <dt className="text-muted-foreground">New cycle</dt>
        <dd className="font-medium">Day {cycle.newCycleStartDay}</dd>
        <dt className="text-muted-foreground">Effective from</dt>
        <dd className="font-medium tabular-nums">{formatDay(effectiveFrom)}</dd>
      </dl>
      {cycle.changesCycle && cycle.transition && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">Transition period</p>
          <p className="tabular-nums">{range(cycle.transition)}</p>
        </div>
      )}
      {cycle.changesCycle && cycle.nextPeriod && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">Next attendance period</p>
          <p className="tabular-nums">{range(cycle.nextPeriod)}</p>
        </div>
      )}
      {cycle.plannedLockDate && (
        <p className="text-sm">
          <span className="text-muted-foreground">Planned lock date: </span>
          <span className="font-medium tabular-nums">{formatDay(cycle.plannedLockDate)}</span>
        </p>
      )}
      {cycle.nextEligibleDate && (
        <p className="text-sm text-muted-foreground">Next eligible date for a cycle change: {formatDay(cycle.nextEligibleDate)}.</p>
      )}
      <p className="text-xs text-muted-foreground">This preview does not lock attendance records.</p>
    </div>
  );
}

const isSet = (value: unknown): boolean => value !== null && value !== undefined && value !== "";

/** A compared value as people read it: durations in hours and minutes (30 → "30 min"), everything else as before. */
const changeText = (policyType: string, field: string, value: unknown): string =>
  isDurationField(policyType, field) && typeof value === "number" ? minutesText(value) : describeValue(value);

/** A plain-language summary of the rules being published, read from the form values (display only). */
function RulesSummary({ config, scopeLabel, effectiveFrom }: { config: Record<string, unknown>; scopeLabel: string; effectiveFrom: string }) {
  const weekdays = Array.isArray(config.weeklyOffDays) ? config.weeklyOffDays.map((day) => optionLabel(String(day))).join(", ") : "";
  const monthly = Array.isArray(config.monthlyOffPatterns) ? config.monthlyOffPatterns.map((pattern) => optionLabel(String(pattern))).join(", ") : "";
  const weeklyOffs =
    config.weeklyOffMode === "fixed_weekdays" ? weekdays || "None" : config.weeklyOffMode === "monthly_pattern" ? monthly || "None" : optionLabel(String(config.weeklyOffMode));
  const rows: Array<[string, string]> = [
    ["Policy name", String(config.policyName ?? "")],
    ["Apply to", scopeLabel],
    ["Effective date", formatDay(effectiveFrom)],
    ["Working hours", `Full day ${minutesText(config.fullDayMinutes)} · Half day ${minutesText(config.halfDayMinutes)}`],
    [
      "Late arrival",
      `Grace ${config.lateGraceMinutes} min${config.halfDayIfLateBeyondMinutes !== null && config.halfDayIfLateBeyondMinutes !== undefined ? ` · half day after ${config.halfDayIfLateBeyondMinutes} min late` : ""} · early exit grace ${config.earlyExitGraceMinutes} min`,
    ],
    [
      "Flexible arrival",
      config.flexibleArrivalEnabled === true
        ? `Window ${config.flexibleArrivalMaxMinutes} min${config.flexibleArrivalExtendCheckout === true ? " · checkout extended" : ""}${config.flexibleArrivalHalfDayCutoffMinutes !== null && config.flexibleArrivalHalfDayCutoffMinutes !== undefined ? ` · half day after ${config.flexibleArrivalHalfDayCutoffMinutes} min` : ""}`
        : "Off",
    ],
    ["Weekly offs", weeklyOffs],
    ["Break type", optionLabel(String(config.breakMode), "breakMode")],
    ["Rounding", config.roundingMode === "none" ? "None" : `${optionLabel(String(config.roundingMode))} to ${config.roundingIntervalMinutes} min`],
    [
      "Punch settings",
      `Single punch ${config.singlePunchHandling === "half_day" ? "counts as half day" : "counts as absent"} · web punch ${config.webPunchEnabled === true ? "on" : "off"} · location check ${config.geofenceMode === "flag" ? "on" : "off"} · offline limit ${config.maxOfflineHours} h`,
    ],
    [
      "Clock in & clock out",
      `Clock In opens ${isSet(config.earlyClockInMinutes) ? `${minutesText(config.earlyClockInMinutes)} before shift start` : "any time (not configured)"} · automatic clock out ${isSet(config.autoClockOutMinutes) ? `${minutesText(config.autoClockOutMinutes)} after shift end` : "off (not configured)"}`,
    ],
  ];
  return (
    <dl className="divide-y rounded-lg border text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="grid gap-1 p-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What publishing would do, read-only: the scope and dates, anything that blocks it, and the settings that change. */
function PreviewPanel({
  preview,
  schema,
  policyType,
  config,
  attendance,
}: {
  preview: PolicyPreviewResponse;
  schema: Record<string, unknown>;
  policyType: string;
  config: Record<string, unknown>;
  attendance: boolean;
}) {
  return (
    <div className="space-y-3">
      {attendance && policyType === "attendance_rules" ? (
        <RulesSummary config={config} scopeLabel={preview.scopeLabel} effectiveFrom={preview.effectiveFrom} />
      ) : (
        <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border p-3 text-sm">
          <dt className="text-muted-foreground">Applies to</dt>
          <dd className="font-medium">{preview.scopeLabel}</dd>
          <dt className="text-muted-foreground">Takes effect</dt>
          <dd className="font-medium tabular-nums">{formatDay(preview.effectiveFrom)}</dd>
          <dt className="text-muted-foreground">Ends</dt>
          <dd className="font-medium tabular-nums">{preview.endsOn ? formatDay(preview.endsOn) : "Ongoing"}</dd>
          {preview.followedBy && (
            <>
              <dt className="text-muted-foreground">Then</dt>
              <dd>{`Version ${preview.followedBy.version} takes over on ${formatDay(preview.followedBy.effectiveFrom)}.`}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Before that</dt>
          <dd>
            {preview.replaces
              ? `Version ${preview.replaces.version} stays in force and ends on ${formatDay(preview.replaces.closesOn)}.`
              : policyType === "leave_rules" ? "No leave policy applies before this date." : "The built-in defaults apply, as they do today."}
          </dd>
        </dl>
      )}

      {policyType === "attendance_period" && preview.attendancePeriod && <CyclePreview cycle={preview.attendancePeriod} effectiveFrom={preview.effectiveFrom} />}

      {preview.retroactive && (
        <div role="note" className="flex gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
          <p>
            This starts {preview.retroactiveDays} {preview.retroactiveDays === 1 ? "day" : "days"} ago, so it changes how those days are read
            from now on. Anything already closed is protected, and publishing is refused if it would reach into it.
          </p>
        </div>
      )}

      {preview.issues.length > 0 && (
        <div role="alert" className="space-y-1 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
          <p className="flex items-center gap-2 font-medium">
            <CircleAlert className="size-4 shrink-0" />
            This can&apos;t be published as it stands
          </p>
          <ul className="list-disc space-y-1 pl-6">
            {preview.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <p className="mb-1.5 text-sm font-medium">
          {preview.basis === "defaults" ? "Compared with the built-in defaults" : `Compared with version ${preview.replaces?.version}`}
        </p>
        {preview.changes.length === 0 ? (
          <p className="rounded-lg border p-3 text-sm text-muted-foreground">No setting changes. Only the start date is new.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {preview.changes.map((change) => (
              <li key={change.field} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
                <span className="text-sm font-medium">{policyType === "leave_rules" && change.field === "rules" ? "Leave type rules" : labelOfField(schema, change.field)}</span>
                <span className="flex items-center gap-1.5 text-sm">
                  <Badge variant="outline">{policyType === "leave_rules" && change.field === "rules" ? `${Array.isArray(change.from) ? change.from.length : 0} type(s)` : changeText(policyType, change.field, change.from)}</Badge>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                  <Badge variant="secondary">{policyType === "leave_rules" && change.field === "rules" ? `${Array.isArray(change.to) ? change.to.length : 0} type(s)` : changeText(policyType, change.field, change.to)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
