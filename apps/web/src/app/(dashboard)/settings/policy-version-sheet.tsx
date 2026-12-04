"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowRight, CircleAlert, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import type { PolicyPreviewResponse, PolicyTypeDetail, PolicyVersionItem, PolicyVersionResponse } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { apiClient, ApiError } from "@/lib/api-client";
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
  type PolicyFormValues,
} from "./policy-format";
import { ReasonField } from "./reason-field";
import { reasonError } from "./settings-format";

type Busy = "preview" | "draft" | "publish" | null;

/**
 * Write a new version of a policy (spec 33): choose where it applies and from when, fill in the type's settings (the form is
 * built from the type's own schema), then review exactly what changes and say why — and either keep it as a draft or publish it.
 * Opened on a draft it edits that draft; the scope of a draft never changes. Mounted fresh each time it opens.
 */
export function PolicyVersionSheet({
  detail,
  draft,
  reviewFirst = false,
  onClose,
  onSaved,
}: {
  detail: PolicyTypeDetail;
  draft?: PolicyVersionItem;
  /** Open straight on the review step (Publish on a draft in the timeline). */
  reviewFirst?: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const fields = useMemo(() => policyFields(detail.jsonSchema), [detail.jsonSchema]);
  const choices = useMemo(() => scopeChoices(detail), [detail]);
  const typeName = detail.type.label;

  const [scope, setScope] = useState(draft ? scopeValue(draft.scopeType, draft.scopeId) : "none");
  const [effectiveFrom, setEffectiveFrom] = useState(draft?.effectiveFrom ?? nextMonthStart(detail.today));
  const [values, setValues] = useState<PolicyFormValues>(() => toFormValues(fields, draft?.config ?? startingConfig(detail, "none")));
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

  const { scopeType, scopeId } = parseScopeValue(scope);
  const config = () => buildConfig(detail.jsonSchema, fields, values);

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
        body: { scopeType, scopeId, effectiveFrom, config: config() },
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
      body: { scopeType, scopeId, effectiveFrom, config: buildConfig(detail.jsonSchema, fields, values) },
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
      const id = await saveDraft();
      if (action === "publish") {
        const published = await apiClient<PolicyVersionResponse>(`/api/settings/policies/versions/${id}/publish`, { method: "POST" });
        toast.success(`${typeName} version ${published.item.version} published`, {
          description: `Takes effect ${formatDay(published.item.effectiveFrom)}. Recorded in the audit log.`,
        });
      } else {
        toast.success("Draft saved", { description: "It has no effect until it is published." });
      }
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

  const isDraftEdit = Boolean(draft);
  const working = busy !== null;

  return (
    <Sheet open onOpenChange={(open) => !open && !working && close()}>
      <SheetContent className="flex flex-col overflow-y-auto sm:max-w-xl">
        <form onSubmit={handleSubmit} className="flex h-full min-h-0 flex-col" noValidate>
          <SheetHeader>
            <SheetTitle>{step === "review" ? "Review and publish" : isDraftEdit ? `Edit draft of ${typeName}` : `New version of ${typeName}`}</SheetTitle>
            <SheetDescription>
              {step === "review"
                ? "Nothing changes until you publish. Earlier dates keep reading the version that was in force then."
                : "A new version never rewrites an earlier one: it takes over from the date you choose."}
            </SheetDescription>
          </SheetHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-2">
            {step === "edit" ? (
              <>
                <Field id="pv-scope" label="Applies to" hint={isDraftEdit ? "A draft keeps the scope it was started with." : undefined}>
                  <Select
                    value={scope}
                    disabled={isDraftEdit || choices.length === 1}
                    onValueChange={(next) => {
                      const nextScope = String(next);
                      setScope(nextScope);
                      setValues(toFormValues(fields, startingConfig(detail, nextScope)));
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

                <Field
                  id="pv-from"
                  label="Takes effect on"
                  hint="The first day this version is in force. The version before it ends the day before."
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

                <div className="space-y-4 rounded-lg border p-3">
                  {fields.map((field) => {
                    const id = `pv-${field.name}`;
                    const error = fieldErrors[field.name];
                    const value = values[field.name];
                    const set = (next: string | boolean) => {
                      setValues((current) => ({ ...current, [field.name]: next }));
                      setFieldErrors((current) => ({ ...current, [field.name]: "" }));
                    };

                    if (field.kind === "boolean") {
                      return (
                        <div key={field.name} className="flex items-center justify-between gap-3">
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

                    return (
                      <Field key={field.name} id={id} label={field.label} hint={field.description ?? undefined} error={error || undefined}>
                        {field.kind === "choice" ? (
                          <Select value={String(value ?? "")} onValueChange={(next) => set(String(next))}>
                            <SelectTrigger id={id} className="w-full" aria-invalid={Boolean(error)}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {field.options.map((option) => (
                                <SelectItem key={option} value={option}>
                                  {option}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <Input
                            id={id}
                            value={String(value ?? "")}
                            onChange={(event) => set(event.target.value)}
                            inputMode={field.kind === "text" ? undefined : "numeric"}
                            maxLength={field.maxLength ?? undefined}
                            aria-invalid={Boolean(error)}
                            aria-describedby={error ? `${id}-error` : undefined}
                          />
                        )}
                      </Field>
                    );
                  })}
                </div>
              </>
            ) : (
              preview && (
                <>
                  <PreviewPanel preview={preview} schema={detail.jsonSchema} />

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
              )
            )}

            {step === "review" && !preview && !formError && <p className="text-sm text-muted-foreground">Preparing the preview…</p>}

            {formError && (
              <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
                <CircleAlert className="mt-0.5 size-4 shrink-0" />
                <p>{formError}</p>
              </div>
            )}
          </div>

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

/** What publishing would do, read-only: the scope and dates, anything that blocks it, and the settings that change. */
function PreviewPanel({ preview, schema }: { preview: PolicyPreviewResponse; schema: Record<string, unknown> }) {
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border p-3 text-sm">
        <dt className="text-muted-foreground">Applies to</dt>
        <dd className="font-medium">{preview.scopeLabel}</dd>
        <dt className="text-muted-foreground">Takes effect</dt>
        <dd className="font-medium tabular-nums">{formatDay(preview.effectiveFrom)} onward</dd>
        <dt className="text-muted-foreground">Before that</dt>
        <dd>
          {preview.replaces
            ? `Version ${preview.replaces.version} stays in force and ends on ${formatDay(preview.replaces.closesOn)}.`
            : "The built-in defaults apply, as they do today."}
        </dd>
      </dl>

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
                <span className="text-sm font-medium">{labelOfField(schema, change.field)}</span>
                <span className="flex items-center gap-1.5 text-sm">
                  <Badge variant="outline">{describeValue(change.from)}</Badge>
                  <ArrowRight className="size-3.5 text-muted-foreground" aria-hidden />
                  <Badge variant="secondary">{describeValue(change.to)}</Badge>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
