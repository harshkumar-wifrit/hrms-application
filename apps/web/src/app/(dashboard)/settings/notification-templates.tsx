"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, FileText, Mail, Pencil, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  NOTIFICATION_CATEGORIES,
  type NotificationTemplateItem,
  type NotificationTemplateResponse,
  type NotificationTemplatesResponse,
} from "@hrms/shared";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, LoadingState } from "@/components/states";
import { CATEGORY_LABELS } from "@/components/notifications/notification-format";
import { apiClient, ApiError } from "@/lib/api-client";
import { FailureView } from "./failure-view";
import { CHANNEL_LABELS, checkTemplate, renderPreview, variableLabel, type TemplateErrors } from "./notification-format";
import { useApiResource } from "./use-api-resource";
import { parseVisualTemplate, removePart, serializeVisualTemplate, type TemplatePart } from "./visual-template";
import { insertChipAtCursor, VisualTemplateEditor } from "./visual-template-editor";

const keyOf = (item: Pick<NotificationTemplateItem, "type" | "channel">): string => `${item.type}:${item.channel}`;

/** Focus ring for the editor's own controls: a 2px dark (light mode) or light (dark mode) ring with a gap, not the shared 50%-opacity one. */
const EDITOR_FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/** One removable variable: its name, its position in the parts it belongs to, and the label it is removed from. */
type RemovableDetail = { name: string; index: number };

/**
 * Accessible removal for variable chips. A chip sits inside a contenteditable and cannot hold a button, so each variable
 * also gets a real "Remove …" button here. Each button removes exactly one part; text around it is left alone.
 */
function RemoveDetails({ details, where, onRemove }: { details: RemovableDetail[]; where: string; onRemove: (index: number) => void }) {
  if (details.length === 0) return null;
  return (
    <ul aria-label={`Details in ${where}`} className="mt-1.5 flex flex-wrap gap-1.5">
      {details.map((detail) => {
        const same = details.filter((other) => other.name === detail.name);
        const ordinal = same.indexOf(detail) + 1;
        return (
          <li key={`${detail.index}-${detail.name}`}>
            <Button type="button" variant="ghost" size="sm" className={`h-7 px-2 text-xs ${EDITOR_FOCUS}`} onClick={() => onRemove(detail.index)}
              aria-label={`Remove ${variableLabel(detail.name)}${same.length > 1 ? ` (${ordinal} of ${same.length})` : ""} from ${where}`}>
              Remove {variableLabel(detail.name)}{same.length > 1 ? ` ${ordinal}` : ""}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function removableDetails(parts: readonly TemplatePart[]): RemovableDetail[] {
  return parts.flatMap((part, index) => (part.kind === "field" ? [{ name: part.name, index }] : []));
}

/**
 * Settings → Notifications → Templates (NTF-001 `[Config]`, spec 45). Every notification's in-app and email text, with
 * its category and delivery priority (fixed in code), the variables it may use and a live preview from sample values.
 * Saves and resets go through the spec 30 override API, which checks the text again and audits each change.
 */
export function NotificationTemplates() {
  const { data, failure, reload } = useApiResource<NotificationTemplatesResponse>("/api/settings/notification-templates");
  const [editing, setEditing] = useState<NotificationTemplateItem | null>(null);
  const [resetting, setResetting] = useState<NotificationTemplateItem | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");

  const groups = useMemo(() => {
    const items = (data?.items ?? []).filter((item) => (categoryFilter === "all" || item.category === categoryFilter) &&
      `${item.name} ${item.description}`.toLowerCase().includes(search.toLowerCase()));
    return NOTIFICATION_CATEGORIES.map((category) => ({ category, items: items.filter((item) => item.category === category) })).filter(
      (group) => group.items.length > 0,
    );
  }, [data, search, categoryFilter]);

  return (
    <Card className="gap-0 py-0">
      <div className="border-b p-4">
        <h2 className="font-medium">Notification templates</h2>
        <p className="text-sm text-muted-foreground">
          Choose a notification, edit its wording, and see a preview before saving.
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Input aria-label="Search notifications" placeholder="Search notifications" value={search} onChange={(event) => setSearch(event.target.value)} />
          <select aria-label="Filter by category" className="h-9 rounded-md border bg-background px-3 text-sm" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
            <option value="all">All categories</option>
            {NOTIFICATION_CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
          </select>
        </div>
      </div>

      {failure ? (
        <div className="p-4">
          <FailureView failure={failure} onRetry={reload} />
        </div>
      ) : !data ? (
        <div className="p-4">
          <LoadingState />
        </div>
      ) : data.items.length === 0 ? (
        <div className="p-4">
          <EmptyState icon={FileText} title="No templates" description="There are no notification texts to edit yet." />
        </div>
      ) : (
        <div className="divide-y">
          {groups.map((group) => (
            <section key={group.category} aria-labelledby={`tpl-group-${group.category}`}>
              <h3 id={`tpl-group-${group.category}`} className="bg-muted/40 px-4 py-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                {CATEGORY_LABELS[group.category]}
              </h3>
              <ul className="divide-y">
                {[...new Set(group.items.map((item) => item.type))].map((type) => { const variants = group.items.filter((item) => item.type === type); const first = variants[0]!; return (
                  <li key={type} className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium">{first.name}</p>
                      </div>
                      <p className="text-sm text-muted-foreground">{first.description}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {variants.map((item) => <Button key={keyOf(item)} variant="outline" size="sm" onClick={() => setEditing(item)} aria-label={`Edit ${item.name} (${CHANNEL_LABELS[item.channel]})`}>
                        <Pencil data-icon="inline-start" /> {CHANNEL_LABELS[item.channel]} {item.isOverridden ? "· Customised" : "· Default"}
                      </Button>)}
                    </div>
                  </li>
                ); })}
              </ul>
            </section>
          ))}
        </div>
      )}
      {data && groups.length === 0 && data.items.length > 0 && <p className="p-4 text-sm text-muted-foreground">No notifications match your search.</p>}

      {editing && (
        <TemplateEditorSheet
          item={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
          onReset={() => setResetting(editing)}
        />
      )}
      {resetting && (
        <ResetDialog
          item={resetting}
          onClose={() => setResetting(null)}
          onDone={() => {
            setResetting(null);
            setEditing(null);
            reload();
          }}
        />
      )}
    </Card>
  );
}

// ─── Editor ─────────────────────────────────────────────────────────────────────────────────────

type BodyBlock = { start: number; end: number; conditional?: Extract<TemplatePart, { kind: "conditional" }>; value: string };

/** Moves focus once React has re-rendered, so a removed control's focus goes to the text it belonged to. */
function focusLater(selector: string) {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus());
}
function bodyBlocks(parts: TemplatePart[]): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (part.kind === "conditional") blocks.push({ start: index, end: index + 1, conditional: part, value: serializeVisualTemplate(part.parts) });
    else if (blocks.at(-1) && !blocks.at(-1)!.conditional && blocks.at(-1)!.end === index) {
      blocks.at(-1)!.end++;
      blocks.at(-1)!.value += serializeVisualTemplate([part]);
    } else blocks.push({ start: index, end: index + 1, value: serializeVisualTemplate([part]) });
  }
  if (blocks.length === 0) blocks.push({ start: 0, end: 0, value: "" });
  return blocks;
}

function TemplateEditorSheet({
  item,
  onClose,
  onSaved,
  onReset,
}: {
  item: NotificationTemplateItem;
  onClose: () => void;
  onSaved: () => void;
  onReset: () => void;
}) {
  const [subject, setSubject] = useState(item.subject);
  const [body, setBody] = useState(item.body);
  const [serverErrors, setServerErrors] = useState<TemplateErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const activeEditor = useRef<HTMLDivElement | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const visualSubject = parseVisualTemplate(subject, item.variables);
  const visualBody = parseVisualTemplate(body, item.variables);
  const visualAvailable = Boolean(visualSubject && visualBody);

  const isDirty = subject !== item.subject || body !== item.body;
  const localErrors = checkTemplate({ subject, body }, item.type, item.variables);
  const errors: TemplateErrors = { subject: localErrors.subject ?? serverErrors.subject, body: localErrors.body ?? serverErrors.body };
  const hasErrors = Boolean(errors.subject || errors.body);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const preview = renderPreview({ subject, body }, item.channel, item.sampleData, item.variables, origin);
  if (item.type === "NT-05" && item.channel === "email") preview.body = preview.body.replace(/Open in the portal: [^\n]+$/, "Secure account link: [single-use link added when sent]");
  const subjectLabel = item.channel === "email" ? "Email subject" : "Title";
  const bodyLabel = item.channel === "email" ? "Email message" : "Message";

  // Leaving the page with unsaved text asks first.
  useEffect(() => {
    if (!isDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty]);

  function requestClose() {
    if (isSaving) return;
    if (isDirty) setConfirmDiscard(true);
    else onClose();
  }

  function insert(name: string) {
    const element = activeEditor.current;
    if (!element || advanced || !visualAvailable) return;
    const value = insertChipAtCursor(element, name);
    if (element.dataset.fieldName === "subject") setSubject(value);
    else {
      // The block bounds come from the current render, not from a focus-time copy: an insert grows the block, so a
      // copy taken before it would leave a stale end and duplicate the chip next time.
      const block = element.closest<HTMLElement>("[data-part-end]");
      const start = Number(block?.dataset.partIndex);
      const end = Number(block?.dataset.partEnd);
      const next = [...visualBody!];
      const part = next[start];
      if (part?.kind === "conditional") next.splice(start, 1, { ...part, parts: parseVisualTemplate(value, item.variables) ?? part.parts });
      else next.splice(start, end - start, ...(parseVisualTemplate(value, item.variables) ?? [{ kind: "text" as const, value }]));
      setBody(serializeVisualTemplate(next));
    }
    setServerErrors({});
  }

  // Removal keeps focus in the message, because the button that was pressed disappears with its variable.
  function removeSubjectDetail(index: number) {
    setSubject(serializeVisualTemplate(removePart(visualSubject!, index)));
    setServerErrors({});
    focusLater('[data-field-name="subject"] [role=textbox]');
  }

  function removeBodyDetail(block: BodyBlock, index: number) {
    const next = [...visualBody!];
    if (block.conditional) next.splice(block.start, 1, { ...block.conditional, parts: removePart(block.conditional.parts, index) });
    else next.splice(block.start, block.end - block.start, ...removePart(visualBody!.slice(block.start, block.end), index));
    setBody(serializeVisualTemplate(next));
    setServerErrors({});
    focusLater(`[data-part-index="${block.start}"] [role=textbox]`);
  }

  async function save() {
    if (hasErrors) return;
    setFormError(null);
    setIsSaving(true);
    try {
      await apiClient<NotificationTemplateResponse>(`/api/settings/notification-templates/${encodeURIComponent(item.type)}/${item.channel}`, {
        method: "PUT",
        body: { subject, body },
      });
      toast.success(`${item.name} (${CHANNEL_LABELS[item.channel]}) saved`, { description: "Change recorded in the audit log." });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && (err.field === "subject" || err.field === "body")) setServerErrors({ [err.field]: err.message });
      else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <>
      <Sheet open onOpenChange={(open) => !open && requestClose()}>
        {/* The base sheet sizes itself with `data-[side=right]:` variants, so the overrides must use the same ones. */}
        <SheetContent className="flex flex-col gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
          <SheetHeader>
            <SheetTitle>
              {item.name} · {CHANNEL_LABELS[item.channel]}
            </SheetTitle>
            <SheetDescription>{item.description}</SheetDescription>
          </SheetHeader>

          <div className="grid gap-6 px-4 pb-4 lg:grid-cols-2">
            <div className="flex flex-col gap-4">
              <div className="space-y-1.5">
                <label htmlFor="tpl-subject" className="text-sm font-medium">
                  {subjectLabel}
                </label>
                {advanced || !visualAvailable ? <Input id="tpl-subject" value={subject} maxLength={200} onChange={(event) => { setSubject(event.target.value); setServerErrors({}); }} /> :
                  <div data-field-name="subject" onFocusCapture={(event) => { activeEditor.current = event.target as HTMLDivElement; activeEditor.current.dataset.fieldName = "subject"; }}>
                    <VisualTemplateEditor value={subject} allowed={item.variables} label={subjectLabel} onChange={(value) => { setSubject(value); setServerErrors({}); }} />
                  </div>}
                {!advanced && visualAvailable && <RemoveDetails details={removableDetails(visualSubject!)} where={subjectLabel.toLowerCase()} onRemove={removeSubjectDetail} />}
                {errors.subject && (
                  <p id="tpl-subject-error" className="text-xs text-destructive">
                    {errors.subject}
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="tpl-body" className="text-sm font-medium">
                  {bodyLabel}
                </label>
                {advanced || !visualAvailable ? <Textarea id="tpl-body" value={body} rows={9} maxLength={5000} onChange={(event) => { setBody(event.target.value); setServerErrors({}); }} /> :
                  <div className="space-y-3">
                    {bodyBlocks(visualBody!).map((block) => <div key={`${block.start}-${block.conditional?.name ?? "message"}`} className={block.conditional ? "rounded-lg border bg-muted/30 p-3" : ""}>
                      {block.conditional && <div className="mb-2"><p className="text-sm font-medium">Optional message</p><p className="text-xs text-muted-foreground">Shown only when {variableLabel(block.conditional.name).toLowerCase()} is available.</p></div>}
                      <div data-part-index={block.start} data-part-end={block.end} onFocusCapture={(event) => { const root = event.target as HTMLDivElement; activeEditor.current = root; root.dataset.fieldName = "body"; }}>
                        <VisualTemplateEditor value={block.value} allowed={item.variables} label={block.conditional ? `Optional message when ${variableLabel(block.conditional.name)} is available` : bodyLabel} multiline onChange={(value) => {
                          const next = [...visualBody!];
                          const replacement = parseVisualTemplate(value, item.variables);
                          if (block.conditional) next.splice(block.start, 1, { ...block.conditional, parts: replacement ?? [{ kind: "text", value }] });
                          else next.splice(block.start, block.end - block.start, ...(replacement ?? [{ kind: "text", value }]));
                          setBody(serializeVisualTemplate(next)); setServerErrors({});
                        }} />
                      </div>
                      <RemoveDetails details={removableDetails(block.conditional ? block.conditional.parts : visualBody!.slice(block.start, block.end))} where={block.conditional ? "the optional message" : bodyLabel.toLowerCase()} onRemove={(index) => removeBodyDetail(block, index)} />
                    </div>)}
                  </div>}
                {errors.body ? (
                  <p id="tpl-body-error" className="text-xs text-destructive">
                    {errors.body}
                  </p>
                ) : (
                  <p id="tpl-body-hint" className="text-xs text-muted-foreground">
                    Add details such as a name or date using the options below.
                  </p>
                )}
              </div>

              {!visualAvailable && <p role="alert" className="text-sm text-muted-foreground">This template contains wording the visual editor cannot safely represent. Use advanced editing to preserve it.</p>}
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground">Add details</summary>
                <p className="mt-2 text-xs text-muted-foreground">Choose a detail to insert where your cursor was last placed.</p>
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Available details">
                  {item.variables.map((name) => (
                    <Button key={name} type="button" variant="outline" size="sm" disabled={advanced || !visualAvailable} className={EDITOR_FOCUS} onMouseDown={(event) => event.preventDefault()} onClick={() => insert(name)} aria-label={`Insert ${variableLabel(name)}`}>
                      {variableLabel(name)}
                    </Button>
                  ))}
                </div>
              </details>
              <Button type="button" variant="ghost" size="sm" className={EDITOR_FOCUS} onClick={() => { activeEditor.current = null; setAdvanced(!advanced); }}>{advanced ? "Visual editor" : "Advanced editing"}</Button>
            </div>

            <section aria-labelledby="tpl-preview-label" className="flex flex-col gap-2">
              <p id="tpl-preview-label" className="text-sm font-medium">
                Live preview
              </p>
              <div className="rounded-lg border bg-background p-4 shadow-sm" aria-live="polite">
                <div className="mb-3 flex items-center gap-2 border-b pb-3 text-xs text-muted-foreground">{item.channel === "email" ? <Mail className="size-4" /> : <Bell className="size-4" />} {item.channel === "email" ? "Email message" : "In-app notification"}</div>
                <p className="text-xs text-muted-foreground">{item.channel === "email" ? "Subject" : "Title"}</p>
                <p className="mb-3 text-sm font-medium break-words">{preview.subject || <span className="text-muted-foreground">(empty)</span>}</p>
                <p className="text-xs text-muted-foreground">{item.channel === "email" ? "Body" : "Message"}</p>
                <pre className="font-sans text-sm break-words whitespace-pre-wrap">{preview.body}</pre>
              </div>
              <p className="text-xs text-muted-foreground">Example details are used here. No employee data is shown.</p>
            </section>
          </div>

          {formError && (
            <p role="alert" className="mx-4 mb-2 text-sm text-destructive">
              {formError}
            </p>
          )}

          <SheetFooter className="mt-auto flex-col-reverse gap-2 border-t sm:flex-row sm:justify-between">
            <Button type="button" variant="ghost" disabled={!item.isOverridden || isSaving} className={EDITOR_FOCUS} onClick={onReset}>
              <RotateCcw data-icon="inline-start" />
              Reset to default
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button type="button" variant="outline" className={EDITOR_FOCUS} onClick={requestClose} disabled={isSaving}>
                Cancel
              </Button>
              <Button type="button" className={EDITOR_FOCUS} onClick={save} disabled={isSaving || !isDirty || hasErrors}>
                {isSaving ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {confirmDiscard && (
        <AlertDialog open onOpenChange={(open) => !open && setConfirmDiscard(false)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
              <AlertDialogDescription>The changes to this template have not been saved.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <Button
                variant="destructive"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
              >
                Discard changes
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

// ─── Reset ──────────────────────────────────────────────────────────────────────────────────────

function ResetDialog({ item, onClose, onDone }: { item: NotificationTemplateItem; onClose: () => void; onDone: () => void }) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reset() {
    setError(null);
    setIsSubmitting(true);
    try {
      await apiClient<NotificationTemplateResponse>(`/api/settings/notification-templates/${encodeURIComponent(item.type)}/${item.channel}`, { method: "DELETE" });
      toast.success(`${item.name} (${CHANNEL_LABELS[item.channel]}) is back to the default text`);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reset to the default text?</AlertDialogTitle>
          <AlertDialogDescription>
            Your company&apos;s wording for {item.name} ({CHANNEL_LABELS[item.channel]}) is replaced by the default:
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="rounded-lg border bg-muted/30 p-3 text-sm">
          <p className="font-medium break-words">{item.defaultSubject}</p>
          <pre className="mt-1 font-sans break-words whitespace-pre-wrap text-muted-foreground">{item.defaultBody}</pre>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={reset} disabled={isSubmitting}>
            {isSubmitting ? "Resetting…" : "Reset to default"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
