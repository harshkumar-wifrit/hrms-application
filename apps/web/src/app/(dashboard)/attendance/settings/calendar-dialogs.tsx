"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { HolidayCalendarSummary, HolidayCalendarView, HolidayView } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/app/(dashboard)/settings/field";
import { apiClient } from "@/lib/api-client";
import { formatHolidayDate } from "@/lib/holiday-format";
import { FormProblem, fieldOf, messageOf } from "./holiday-types";

type Errors = Record<string, string | undefined>;

/** Holds a request's error against its field (or the form) and blocks a second submission while one runs. */
export function useSubmit() {
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setErrors({});
    try {
      await action();
    } catch (err) {
      setErrors({ [fieldOf(err) ?? "form"]: messageOf(err) });
    } finally {
      setBusy(false);
    }
  };
  return { errors, busy, run };
}

export function FormError({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  ) : null;
}

const toInt = (value: string): number => (value.trim() === "" ? Number.NaN : Number(value));

export function CreateCalendarDialog({ year, onClose, onCreated }: { year: number; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [calendarYear, setCalendarYear] = useState(String(year));
  const [allowance, setAllowance] = useState("0");
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { item } = await apiClient<{ item: HolidayCalendarView }>("/api/holidays/calendars", {
        method: "POST",
        body: { name, year: toInt(calendarYear), optionalAllowance: toInt(allowance) },
      });
      toast.success(`${item.name} created as a draft`);
      onCreated(item.id);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>New holiday calendar</DialogTitle>
            <DialogDescription>It starts as a draft and affects nobody until you publish it.</DialogDescription>
          </DialogHeader>
          <Field id="cal-name" label="Calendar name" error={errors.name} hint="For example the location it covers and the year.">
            <Input id="cal-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? "cal-name-error" : undefined} autoFocus />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="cal-year" label="Year" error={errors.year}>
              <Input id="cal-year" inputMode="numeric" value={calendarYear} onChange={(e) => setCalendarYear(e.target.value)} aria-invalid={Boolean(errors.year)} aria-describedby={errors.year ? "cal-year-error" : undefined} />
            </Field>
            <Field id="cal-allowance" label="Optional holidays an employee may pick" error={errors.optionalAllowance} hint="0 = none.">
              <Input id="cal-allowance" inputMode="numeric" value={allowance} onChange={(e) => setAllowance(e.target.value)} aria-invalid={Boolean(errors.optionalAllowance)} aria-describedby={errors.optionalAllowance ? "cal-allowance-error" : undefined} />
            </Field>
          </div>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save draft"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CopyCalendarDialog({ source, onClose, onCopied }: { source: HolidayCalendarSummary; onClose: () => void; onCopied: (id: string) => void }) {
  const [name, setName] = useState(source.name.replace(String(source.year), String(source.year + 1)));
  const [year, setYear] = useState(String(source.year + 1));
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const result = await apiClient<{ item: HolidayCalendarView; skipped: { date: string; name: string }[] }>(`/api/holidays/calendars/${source.id}/copy`, {
        method: "POST",
        body: { name, year: toInt(year) },
      });
      if (result.skipped.length > 0) {
        toast.warning(`Copied as a draft. Not copied — add them on a date of your choice: ${result.skipped.map((s) => `${s.name} (${formatHolidayDate(s.date)})`).join(", ")}`, { duration: 15000 });
      } else {
        toast.success("Copied as a draft. Check every date before publishing.");
      }
      onCopied(result.item.id);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Copy {source.name}</DialogTitle>
            <DialogDescription>
              Creates a draft with the same holiday names, kinds, notes and allowance on the same day and month. Festivals move between years: review every
              date before publishing. Branch assignments, the company default and employees&apos; picks are not copied.
            </DialogDescription>
          </DialogHeader>
          <Field id="copy-name" label="New calendar name" error={errors.name}>
            <Input id="copy-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-invalid={Boolean(errors.name)} autoFocus />
          </Field>
          <Field id="copy-year" label="Year" error={errors.year}>
            <Input id="copy-year" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value)} aria-invalid={Boolean(errors.year)} />
          </Field>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Copying…" : "Copy as draft"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function HolidayDialog({
  calendar,
  holiday,
  onClose,
  onSaved,
}: {
  calendar: HolidayCalendarView;
  holiday: HolidayView | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(holiday?.date ?? "");
  const [name, setName] = useState(holiday?.name ?? "");
  const [kind, setKind] = useState<"mandatory" | "optional">(holiday?.kind ?? "mandatory");
  const [note, setNote] = useState(holiday?.note ?? "");
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (holiday) {
        const changes: Record<string, unknown> = {};
        if (date !== holiday.date) changes.date = date;
        if (name !== holiday.name) changes.name = name;
        if (kind !== holiday.kind) changes.kind = kind;
        if ((note || null) !== holiday.note) changes.note = note;
        if (Object.keys(changes).length === 0) {
          onClose();
          return;
        }
        await apiClient(`/api/holidays/holidays/${holiday.id}`, { method: "PATCH", body: changes });
        toast.success("Holiday updated");
      } else {
        await apiClient(`/api/holidays/calendars/${calendar.id}/holidays`, { method: "POST", body: { date, name, kind, note } });
        toast.success(`${name} added`);
      }
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{holiday ? `Edit ${holiday.name}` : "Add a holiday"}</DialogTitle>
            <DialogDescription>
              {calendar.status === "published"
                ? "This calendar is published: the change applies at once, and a date inside a locked attendance period is refused."
                : "A draft: nothing applies until you publish."}
            </DialogDescription>
          </DialogHeader>
          <Field id="hol-date" label="Date" error={errors.date}>
            <Input
              id="hol-date"
              type="date"
              min={`${calendar.year}-01-01`}
              max={`${calendar.year}-12-31`}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-invalid={Boolean(errors.date)}
              aria-describedby={errors.date ? "hol-date-error" : undefined}
              autoFocus
            />
          </Field>
          <Field id="hol-name" label="Name" error={errors.name}>
            <Input id="hol-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? "hol-name-error" : undefined} />
          </Field>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Kind</legend>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2">
                <input type="radio" name="hol-kind" value="mandatory" checked={kind === "mandatory"} onChange={() => setKind("mandatory")} />
                Mandatory — a holiday for everyone the calendar covers
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="hol-kind" value="optional" checked={kind === "optional"} onChange={() => setKind("optional")} />
                Optional — only for employees who pick it
              </label>
            </div>
            {errors.kind && <p className="text-xs text-destructive">{errors.kind}</p>}
          </fieldset>
          <Field id="hol-note" label="Note (optional)" error={errors.note}>
            <Textarea id="hol-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : holiday ? "Save" : "Add holiday"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AssignmentDialog({
  calendar,
  branches,
  onClose,
  onSaved,
}: {
  calendar: HolidayCalendarView;
  branches: { id: string; name: string; status: string; legalEntityName: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [target, setTarget] = useState<string>("");
  const [from, setFrom] = useState(`${calendar.year}-01-01`);
  const [to, setTo] = useState(`${calendar.year}-12-31`);
  const { errors, busy, run } = useSubmit();
  const active = branches.filter((b) => b.status === "active");

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (target === "") throw new FormProblem("Choose a branch or the company default", "branchId");
      await apiClient(`/api/holidays/calendars/${calendar.id}/assignments`, {
        method: "POST",
        body: { branchId: target === "default" ? null : target, effectiveFrom: from, effectiveTo: to },
      });
      toast.success(target === "default" ? "Set as the company default" : "Branch assigned");
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Assign {calendar.name}</DialogTitle>
            <DialogDescription>
              The company default applies only to branches with no calendar of their own on a day — never in addition to theirs. A branch, and the company
              default, can have one published calendar on any day.
            </DialogDescription>
          </DialogHeader>
          <Field id="asg-target" label="Applies to" error={errors.branchId}>
            <select id="asg-target" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={target} onChange={(e) => setTarget(e.target.value)} autoFocus>
              <option value="">Choose…</option>
              <option value="default">Company default (fallback)</option>
              {active.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} · {b.legalEntityName}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="asg-from" label="From" error={errors.effectiveFrom}>
              <Input id="asg-from" type="date" min={`${calendar.year}-01-01`} max={`${calendar.year}-12-31`} value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field id="asg-to" label="To" error={errors.effectiveTo}>
              <Input id="asg-to" type="date" min={`${calendar.year}-01-01`} max={`${calendar.year}-12-31`} value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Assign"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RevokePickDialog({ pick, onClose, onSaved }: { pick: { id: string; holidayName: string; date: string; employee: { name: string } }; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState("");
  const { errors, busy, run } = useSubmit();
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await apiClient(`/api/holidays/picks/${pick.id}/revoke`, { method: "POST", body: { reason } });
      toast.success(`${pick.employee.name}'s pick was revoked; they have been notified`);
      onSaved();
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Revoke {pick.employee.name}&apos;s pick?</DialogTitle>
            <DialogDescription>
              {pick.holidayName} on {formatHolidayDate(pick.date)}. The pick is given back to them, and they are told why.
            </DialogDescription>
          </DialogHeader>
          <Field id="revoke-reason" label="Reason the employee will see" error={errors.reason}>
            <Textarea id="revoke-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus aria-invalid={Boolean(errors.reason)} />
          </Field>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? "Revoking…" : "Revoke pick"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Import calendar", step 1: the draft the file goes into — an existing draft of the year, or a new draft created here
 * (name, year, allowance; the same request as "New calendar"). The caller then opens that calendar with its import
 * dialog, where the file is previewed and confirmed; assignment and publishing stay manual on the calendar.
 */
export function ImportCalendarDialog({
  year,
  drafts,
  onClose,
  onChosen,
}: {
  year: number;
  drafts: HolidayCalendarSummary[];
  onClose: () => void;
  onChosen: (id: string) => void;
}) {
  const [target, setTarget] = useState<"new" | "existing">(drafts.length > 0 ? "existing" : "new");
  const [draftId, setDraftId] = useState(drafts[0]?.id ?? "");
  const [name, setName] = useState("");
  const [calendarYear, setCalendarYear] = useState(String(year));
  const [allowance, setAllowance] = useState("0");
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (target === "existing") {
        if (!draftId) throw new FormProblem("Choose a draft calendar", "draftId");
        onChosen(draftId);
        return;
      }
      const { item } = await apiClient<{ item: HolidayCalendarView }>("/api/holidays/calendars", {
        method: "POST",
        body: { name, year: toInt(calendarYear), optionalAllowance: toInt(allowance) },
      });
      toast.success(`${item.name} created as a draft`);
      onChosen(item.id);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Import a holiday calendar</DialogTitle>
            <DialogDescription>
              Choose the draft the CSV goes into. Next you select the file, check the preview and confirm. Importing never publishes: assign the calendar
              to branches or as the company default and publish it yourself afterwards.
            </DialogDescription>
          </DialogHeader>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Import into</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="import-target" value="new" checked={target === "new"} onChange={() => setTarget("new")} />
              A new draft calendar
            </label>
            <label className={`flex items-center gap-2 text-sm ${drafts.length === 0 ? "text-muted-foreground" : ""}`}>
              <input type="radio" name="import-target" value="existing" checked={target === "existing"} disabled={drafts.length === 0} onChange={() => setTarget("existing")} />
              An existing draft of {year}
              {drafts.length === 0 && " (none)"}
            </label>
          </fieldset>

          {target === "existing" ? (
            <Field id="import-draft" label="Draft calendar" error={errors.draftId}>
              <select
                id="import-draft"
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                value={draftId}
                onChange={(e) => setDraftId(e.target.value)}
                aria-invalid={Boolean(errors.draftId)}
              >
                {drafts.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.mandatoryCount + d.optionalCount} holidays)
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <>
              <Field id="import-cal-name" label="Calendar name" error={errors.name} hint="For example the location it covers and the year.">
                <Input id="import-cal-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-invalid={Boolean(errors.name)} autoFocus />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field id="import-cal-year" label="Year" error={errors.year}>
                  <Input id="import-cal-year" inputMode="numeric" value={calendarYear} onChange={(e) => setCalendarYear(e.target.value)} aria-invalid={Boolean(errors.year)} />
                </Field>
                <Field id="import-cal-allowance" label="Optional holidays an employee may pick" error={errors.optionalAllowance} hint="0 = none.">
                  <Input id="import-cal-allowance" inputMode="numeric" value={allowance} onChange={(e) => setAllowance(e.target.value)} aria-invalid={Boolean(errors.optionalAllowance)} />
                </Field>
              </div>
            </>
          )}
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : target === "new" ? "Create draft and continue" : "Continue"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Export calendar": one of the year's calendars, draft or published, as an import-compatible CSV. */
export function ExportCalendarDialog({
  calendars,
  onClose,
  onExport,
}: {
  calendars: HolidayCalendarSummary[];
  onClose: () => void;
  onExport: (calendar: HolidayCalendarSummary) => Promise<boolean>;
}) {
  const [calendarId, setCalendarId] = useState(calendars[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const chosen = calendars.find((c) => c.id === calendarId);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!chosen || busy) return;
    setBusy(true);
    const ok = await onExport(chosen);
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={(e) => void submit(e)} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Export a holiday calendar</DialogTitle>
            <DialogDescription>
              Downloads every holiday of the calendar as CSV (<code>date,name,kind,note</code>), sorted by date — the same columns the import reads.
              Employees&apos; optional-holiday picks are not included.
            </DialogDescription>
          </DialogHeader>
          <Field id="export-calendar" label="Calendar">
            <select id="export-calendar" className="h-9 w-full rounded-md border bg-background px-3 text-sm" value={calendarId} onChange={(e) => setCalendarId(e.target.value)}>
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {c.status === "published" ? "Published" : "Draft"} ({c.mandatoryCount + c.optionalCount} holidays)
                </option>
              ))}
            </select>
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !chosen}>
              {busy ? "Exporting…" : "Export CSV"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
