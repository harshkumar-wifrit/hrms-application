"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { FileDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Field } from "@/app/(dashboard)/settings/field";
import { apiClient, apiUploadCsv } from "@/lib/api-client";
import { dayLabel, type BulkPreview, type RosterDay, type RosterRow } from "../shift-types";
import { FormError, useSubmit } from "../settings/calendar-dialogs";
import { downloadHolidayCsv } from "../settings/holiday-files";
import { FormProblem } from "../settings/holiday-types";

/** `GET /api/roster/options`. */
export type RosterOptions = {
  today: string;
  departments: { id: string; name: string }[];
  branches: { id: string; name: string }[];
  shifts: { id: string; code: string; name: string }[];
  rotations: { id: string; name: string; cycleDays: number }[];
};

const selectClass = "h-9 w-full rounded-md border bg-background px-3 text-sm";

/** A shift or rotation picker: the value is `shift:<id>` or `rotation:<id>`. */
function TargetSelect({ id, value, onChange, options, allowOff = false }: { id: string; value: string; onChange: (value: string) => void; options: RosterOptions; allowOff?: boolean }) {
  return (
    <select id={id} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
      {allowOff && <option value="off">Day off</option>}
      <optgroup label="Shifts">
        {options.shifts.map((shift) => (
          <option key={shift.id} value={`shift:${shift.id}`}>
            {shift.name}
          </option>
        ))}
      </optgroup>
      {!allowOff && options.rotations.length > 0 && (
        <optgroup label="Rotations">
          {options.rotations.map((rotation) => (
            <option key={rotation.id} value={`rotation:${rotation.id}`}>
              {rotation.name} ({rotation.cycleDays}-day cycle)
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

const targetBody = (value: string) =>
  value.startsWith("rotation:") ? { rotationPatternId: value.slice(9), shiftId: null } : { shiftId: value.replace(/^shift:/, ""), rotationPatternId: null };

/** Who an assignment is for: a person already chosen (from a row), or none yet (the dialog offers a search). */
export type AssignSubject = { id: string; name: string };

type PickerRow = { employee: { id: string; code: string; name: string }; canAssign: boolean };

/** Search the people the caller may assign (`GET /api/roster/assignment-table`, scoped). */
function EmployeePicker({ value, onChange, error }: { value: AssignSubject | null; onChange: (subject: AssignSubject) => void; error?: string }) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const people = useApiResource<{ rows: PickerRow[] }>(`/api/roster/assignment-table?pageSize=25${term ? `&q=${encodeURIComponent(term)}` : ""}`);
  const choices = (people.data?.rows ?? []).filter((item) => item.canAssign);
  return (
    <div className="grid gap-2">
      <Field id="assign-search" label="Find the employee" hint="Search by name or code.">
        <Input id="assign-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or code" />
      </Field>
      <Field id="assign-employee" label="Employee" error={error}>
        <select
          id="assign-employee"
          className={selectClass}
          value={value?.id ?? ""}
          aria-invalid={Boolean(error)}
          onChange={(e) => {
            const chosen = choices.find((item) => item.employee.id === e.target.value);
            if (chosen) onChange({ id: chosen.employee.id, name: chosen.employee.name });
          }}
        >
          <option value="">{people.failure ? "Could not load people" : people.data ? "Choose an employee" : "Loading…"}</option>
          {choices.map((item) => (
            <option key={item.employee.id} value={item.employee.id}>
              {item.employee.name} · {item.employee.code}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/**
 * Assign a shift or a published rotation from a date (mode "assign"), or change the shift a person has (mode "change").
 * An open assignment that started earlier ends the day before. History is kept: nothing is overwritten.
 */
export function AssignDialog({
  subject: initial,
  mode = "assign",
  options,
  onClose,
  onDone,
}: {
  subject: AssignSubject | null;
  mode?: "assign" | "change";
  options: RosterOptions;
  onClose: () => void;
  onDone: (name: string) => void;
}) {
  const [picked, setPicked] = useState<AssignSubject | null>(initial);
  const subject = initial ?? picked;
  const [target, setTarget] = useState(options.shifts[0] ? `shift:${options.shifts[0].id}` : "");
  const [from, setFrom] = useState(options.today);
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (!subject) throw new FormProblem("Choose an employee", "employeeId");
      if (!target) throw new FormProblem("Choose a shift or a rotation", "shiftId");
      await apiClient("/api/roster/assignments", {
        method: "POST",
        body: { employeeId: subject.id, ...targetBody(target), effectiveFrom: from, effectiveTo: to || null, reason: reason || undefined },
      });
      toast.success(`${subject.name}: shift saved from ${dayLabel(from, { day: "numeric", month: "short", year: "numeric" })}`);
      onDone(subject.name);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{mode === "change" ? `Change shift${subject ? ` for ${subject.name}` : ""}` : "Assign a shift"}</DialogTitle>
            <DialogDescription>
              {mode === "change"
                ? "The new shift applies from the date you choose. The earlier shift keeps its dates in the history."
                : "Choose the person, the shift and the dates. Overlapping dates are refused, never overwritten."}
            </DialogDescription>
          </DialogHeader>
          {!initial && <EmployeePicker value={picked} onChange={setPicked} error={errors.employeeId} />}
          <Field id="assign-target" label="Shift or rotation" error={errors.shiftId ?? errors.rotationPatternId}>
            <TargetSelect id="assign-target" value={target} onChange={setTarget} options={options} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="assign-from" label="From" error={errors.effectiveFrom}>
              <Input id="assign-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-invalid={Boolean(errors.effectiveFrom)} />
            </Field>
            <Field id="assign-to" label="To (optional)" error={errors.effectiveTo} hint="Leave empty for no end date.">
              <Input id="assign-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-invalid={Boolean(errors.effectiveTo)} />
            </Field>
          </div>
          <Field id="assign-reason" label="Reason (optional)" error={errors.reason}>
            <Input id="assign-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
          <FormError message={errors.form ?? errors.employeeId} />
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

/** One day: another shift or a day off, with a reason — or edit / remove the change that day already has. */
export function OverrideDialog({ row, day, options, onClose, onDone }: { row: RosterRow; day: RosterDay; options: RosterOptions; onClose: () => void; onDone: () => void }) {
  const existing = day.source === "override" ? day.overrideId : null;
  const [target, setTarget] = useState(existing && day.status === "off" ? "off" : day.shift ? `shift:${day.shift.id}` : options.shifts[0] ? `shift:${options.shifts[0].id}` : "off");
  const [reason, setReason] = useState("");
  const { errors, busy, run } = useSubmit();
  const date = dayLabel(day.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const choice = target === "off" ? { off: true, shiftId: null } : { shiftId: target.replace(/^shift:/, ""), off: false };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (existing) await apiClient(`/api/roster/overrides/${existing}`, { method: "PATCH", body: { ...choice, reason } });
      else await apiClient("/api/roster/overrides", { method: "POST", body: { employeeId: row.employee.id, date: day.date, ...choice, reason } });
      toast.success(`Roster changed for ${date}`);
      onDone();
    });
  };
  const remove = () =>
    void run(async () => {
      await apiClient(`/api/roster/overrides/${existing}`, { method: "DELETE" });
      toast.success(`One-day change on ${date} removed`);
      onDone();
    });

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{row.employee.name} · {date}</DialogTitle>
            <DialogDescription>
              {existing ? "This day already has a one-day change. Edit it, or remove it to go back to the assignment." : "A one-day change wins over the assignment and the default for this day only."}
            </DialogDescription>
          </DialogHeader>
          {day.holiday && <p className="text-sm">This day is a holiday: {day.holiday.name}.</p>}
          <Field id="override-target" label="That day" error={errors.shiftId ?? errors.off}>
            <TargetSelect id="override-target" value={target} onChange={setTarget} options={options} allowOff />
          </Field>
          <Field id="override-reason" label="Reason" error={errors.reason}>
            <Input id="override-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus aria-invalid={Boolean(errors.reason)} />
          </Field>
          <FormError message={errors.form ?? errors.date ?? errors.employeeId} />
          <DialogFooter className="gap-2">
            {existing && (
              <Button type="button" variant="outline" onClick={remove} disabled={busy}>
                Remove change
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_LABEL = { ready: "Ready", warning: "Ends current", conflict: "Conflict", error: "Error" } as const;

/**
 * Assign one shift or rotation to many people: everyone matching a branch / department filter, or the rows of a CSV.
 * Always a read-only preview first; confirm sends the preview's fingerprint, and a stale preview is refused.
 */
export function BulkAssignDialog({ options, onClose, onDone }: { options: RosterOptions; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<"filter" | "csv">("filter");
  const [branchId, setBranchId] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [target, setTarget] = useState(options.shifts[0] ? `shift:${options.shifts[0].id}` : "");
  const [from, setFrom] = useState(options.today);
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const { errors, busy, run } = useSubmit();

  const filterBody = () => ({
    filter: { ...(branchId ? { branchId } : {}), ...(departmentId ? { departmentId } : {}) },
    ...targetBody(target),
    effectiveFrom: from,
    reason: reason || undefined,
  });
  const csvQuery = (fingerprint?: string) => {
    const params = new URLSearchParams({ effectiveFrom: from });
    if (reason) params.set("reason", reason);
    if (fingerprint) params.set("fingerprint", fingerprint);
    return params.toString();
  };

  const runPreview = () =>
    void run(async () => {
      setPreview(null);
      if (mode === "filter") {
        if (!branchId && !departmentId) throw new FormProblem("Choose a branch or a department", "filter");
        setPreview(await apiClient<BulkPreview>("/api/roster/bulk/filter/preview", { method: "POST", body: filterBody() }));
      } else {
        if (!file) throw new FormProblem("Choose a CSV file", "file");
        setPreview(await apiUploadCsv<BulkPreview>(`/api/roster/bulk/csv/preview?${csvQuery()}`, file));
      }
    });

  const confirm = () =>
    void run(async () => {
      if (!preview) return;
      const result =
        mode === "filter"
          ? await apiClient<{ applied: number }>("/api/roster/bulk/filter/confirm", { method: "POST", body: { ...filterBody(), fingerprint: preview.fingerprint } })
          : await apiUploadCsv<{ applied: number }>(`/api/roster/bulk/csv/confirm?${csvQuery(preview.fingerprint)}`, file!);
      toast.success(`${result.applied} ${result.applied === 1 ? "person" : "people"} assigned`);
      onDone();
    });

  const changed = () => setPreview(null);

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <div className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Bulk assign</DialogTitle>
            <DialogDescription>Nothing changes until you confirm the preview. Each person&apos;s open assignment ends the day before the new start.</DialogDescription>
          </DialogHeader>
          <div className="inline-flex w-fit rounded-md border p-0.5" role="group" aria-label="Choose people by">
            <Button size="sm" variant={mode === "filter" ? "default" : "ghost"} aria-pressed={mode === "filter"} onClick={() => { setMode("filter"); changed(); }}>
              By branch or department
            </Button>
            <Button size="sm" variant={mode === "csv" ? "default" : "ghost"} aria-pressed={mode === "csv"} onClick={() => { setMode("csv"); changed(); }}>
              From a CSV file
            </Button>
          </div>

          {mode === "filter" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="bulk-branch" label="Branch" error={errors.filter}>
                <select id="bulk-branch" className={selectClass} value={branchId} onChange={(e) => { setBranchId(e.target.value); changed(); }}>
                  <option value="">Any branch</option>
                  {options.branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="bulk-dept" label="Department">
                <select id="bulk-dept" className={selectClass} value={departmentId} onChange={(e) => { setDepartmentId(e.target.value); changed(); }}>
                  <option value="">Any department</option>
                  {options.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="bulk-target" label="Shift or rotation" error={errors.shiftId} className="space-y-1.5 sm:col-span-2">
                <TargetSelect id="bulk-target" value={target} onChange={(value) => { setTarget(value); changed(); }} options={options} />
              </Field>
            </div>
          ) : (
            <div className="grid gap-2">
              <p className="text-sm text-muted-foreground">One row per person: <code>employee_code</code>, and either <code>shift_code</code> or <code>rotation_name</code>. At most 1000 rows.</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => void downloadHolidayCsv("/api/roster/bulk/template", "Template downloaded")}>
                  <FileDown /> Download template
                </Button>
                <label className="sr-only" htmlFor="bulk-file">
                  CSV file
                </label>
                <input id="bulk-file" type="file" accept=".csv,text/csv" className="text-sm" onChange={(e) => { setFile(e.target.files?.[0] ?? null); changed(); }} />
              </div>
              {errors.file && <p className="text-xs text-destructive">{errors.file}</p>}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="bulk-from" label="From" error={errors.effectiveFrom}>
              <Input id="bulk-from" type="date" value={from} onChange={(e) => { setFrom(e.target.value); changed(); }} />
            </Field>
            <Field id="bulk-reason" label="Reason (optional)">
              <Input id="bulk-reason" value={reason} onChange={(e) => { setReason(e.target.value); changed(); }} maxLength={300} />
            </Field>
          </div>

          {preview && (
            <div className="grid gap-2" aria-live="polite">
              <div className="flex flex-wrap gap-2 text-sm">
                <Badge>{preview.counts.ready} ready</Badge>
                <Badge variant="secondary">{preview.counts.warning} ending a current assignment</Badge>
                <Badge variant="outline">{preview.counts.conflict} conflicts</Badge>
                <Badge variant="destructive">{preview.counts.error} errors</Badge>
              </div>
              <div className="max-h-72 overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {mode === "csv" && <TableHead>Row</TableHead>}
                      <TableHead>Person</TableHead>
                      <TableHead>Now</TableHead>
                      <TableHead>New</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {preview.rows.map((row, index) => (
                      <TableRow key={`${row.rowNumber ?? index}-${row.employeeCode ?? ""}`}>
                        {mode === "csv" && <TableCell>{row.rowNumber}</TableCell>}
                        <TableCell>
                          <div>{row.employeeName ?? row.employeeCode ?? "—"}</div>
                          {row.employeeName && <div className="text-xs text-muted-foreground">{row.employeeCode}</div>}
                        </TableCell>
                        <TableCell className="text-sm">{row.currentLabel}</TableCell>
                        <TableCell className="text-sm">{row.proposedLabel ?? "—"}</TableCell>
                        <TableCell className="text-sm">
                          <div className="font-medium">{STATUS_LABEL[row.status]}</div>
                          {[...new Set(row.messages)].map((message) => (
                            <div key={message} className="text-xs text-muted-foreground">
                              {message}
                            </div>
                          ))}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {!preview.canConfirm && <p className="text-sm text-destructive">Fix the conflicts and errors, then preview again.</p>}
            </div>
          )}

          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            {preview?.canConfirm ? (
              <Button type="button" onClick={confirm} disabled={busy}>
                {busy ? "Applying…" : `Confirm ${preview.total} ${preview.total === 1 ? "assignment" : "assignments"}`}
              </Button>
            ) : (
              <Button type="button" onClick={runPreview} disabled={busy || !target}>
                {busy ? "Checking…" : "Preview"}
              </Button>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
