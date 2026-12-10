"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronUp } from "lucide-react";
import { formatMinutes, shiftHours, shiftVersionIssues, type ShiftKind } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/app/(dashboard)/settings/field";
import { apiClient } from "@/lib/api-client";
import type { ShiftDetail, ShiftItem } from "../shift-types";
import { FormError, useSubmit } from "./calendar-dialogs";
import { DurationField } from "./duration-field";
import { FormProblem } from "./holiday-types";
import { errorProps } from "./shift-dialogs";

const selectClass = "h-9 w-full rounded-md border bg-background px-3 text-sm";

/** "" → null (inherit / not set); otherwise a whole number, or NaN for the server to refuse with its own message. */
const optionalInt = (value: string): number | null => (value.trim() === "" ? null : Number(value));
const optionalTime = (value: string): string | null => (value === "" ? null : value);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="grid gap-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

/**
 * Create a shift, or with `shift` save a change to it. A change is stored as a new version from the date chosen; days
 * before that date keep their timing. Attendance rules are optional and grouped under "Advanced attendance rules".
 */
export function ShiftFormDialog({ shift, today, onClose, onSaved }: { shift?: ShiftItem; today: string; onClose: () => void; onSaved: (detail: ShiftDetail) => void }) {
  const base = shift?.upcoming ?? shift?.current ?? null;
  const [code, setCode] = useState("");
  const [name, setName] = useState(shift?.name ?? "");
  const [kind, setKind] = useState<ShiftKind>(shift?.kind ?? "fixed");
  const [startTime, setStartTime] = useState(base?.startTime ?? "09:00");
  const [endTime, setEndTime] = useState(base?.endTime ?? "18:00");
  const [breakMinutes, setBreakMinutes] = useState(String(base?.scheduledBreakMinutes ?? 60));
  const [breakPaid, setBreakPaid] = useState(base?.breakPaid ?? false);
  const [required, setRequired] = useState(base?.requiredMinutes ? String(base.requiredMinutes) : "");
  const [coreStart, setCoreStart] = useState(base?.coreStart ?? "");
  const [coreEnd, setCoreEnd] = useState(base?.coreEnd ?? "");
  const [graceIn, setGraceIn] = useState(base?.graceInMinutes != null ? String(base.graceInMinutes) : "");
  const [graceOut, setGraceOut] = useState(base?.graceOutMinutes != null ? String(base.graceOutMinutes) : "");
  const [halfDay, setHalfDay] = useState(base?.halfDayMinutes != null ? String(base.halfDayMinutes) : "");
  const [fullDay, setFullDay] = useState(base?.fullDayMinutes != null ? String(base.fullDayMinutes) : "");
  const [earlyIn, setEarlyIn] = useState(base?.earlyClockInMinutes != null ? String(base.earlyClockInMinutes) : "");
  const [autoOut, setAutoOut] = useState(base?.autoClockOutMinutes != null ? String(base.autoClockOutMinutes) : "");
  const hasAdvanced = [graceIn, graceOut, halfDay, fullDay, earlyIn, autoOut].some((value) => value !== "");
  const [advancedOpen, setAdvancedOpen] = useState(hasAdvanced);
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [reason, setReason] = useState("");
  const { errors, busy, run } = useSubmit();
  const flexible = kind === "flexible";

  const version = {
    effectiveFrom,
    startTime,
    endTime,
    scheduledBreakMinutes: Number(breakMinutes || 0),
    breakPaid,
    requiredMinutes: flexible ? optionalInt(required) : null,
    coreStart: flexible ? optionalTime(coreStart) : null,
    coreEnd: flexible ? optionalTime(coreEnd) : null,
    graceInMinutes: optionalInt(graceIn),
    graceOutMinutes: optionalInt(graceOut),
    halfDayMinutes: optionalInt(halfDay),
    fullDayMinutes: optionalInt(fullDay),
    earlyClockInMinutes: optionalInt(earlyIn),
    autoClockOutMinutes: optionalInt(autoOut),
  };
  const hours = useMemo(() => {
    if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime) || startTime === endTime) return null;
    return shiftHours({ startTime, endTime, scheduledBreakMinutes: Number(breakMinutes || 0), breakPaid, requiredMinutes: flexible ? optionalInt(required) : null }, kind);
  }, [startTime, endTime, breakMinutes, breakPaid, required, flexible, kind]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const issue = shiftVersionIssues({ ...version, breakStart: null, breakEnd: null }, kind)[0];
      if (issue) throw new FormProblem(issue.message, issue.field);
      const detail = shift
        ? await apiClient<ShiftDetail>(`/api/shifts/${shift.id}/versions`, { method: "POST", body: { ...version, changeReason: reason || undefined } })
        : await apiClient<ShiftDetail>("/api/shifts", { method: "POST", body: { code, name, kind, ...version } });
      toast.success(shift ? `${shift.name} updated from ${effectiveFrom}` : `${detail.shift.name} created`);
      onSaved(detail);
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{shift ? `Edit ${shift.name}` : "New shift"}</DialogTitle>
            <DialogDescription>
              {shift ? "Changes apply from the date you choose. Days before it keep their current timing." : "Times follow each employee's branch timezone, or the company timezone."}
            </DialogDescription>
          </DialogHeader>

          {!shift && (
            <Section title="Shift details">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field id="shift-name" label="Shift name" error={errors.name} className="space-y-1.5 sm:col-span-2">
                  <Input id="shift-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus {...errorProps(errors, "name", "shift-name")} />
                </Field>
                <Field id="shift-code" label="Shift code" error={errors.code} hint="Letters, digits or hyphens.">
                  <Input id="shift-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={20} {...errorProps(errors, "code", "shift-code")} />
                </Field>
              </div>
              <Field id="shift-kind" label="Shift type" error={errors.kind}>
                <select id="shift-kind" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as ShiftKind)}>
                  <option value="fixed">Fixed hours</option>
                  <option value="flexible">Flexible hours</option>
                </select>
              </Field>
            </Section>
          )}

          <Section title="Timing">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="shift-start" label={flexible ? "Window opens" : "Start time"} error={errors.startTime}>
                <Input id="shift-start" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} {...errorProps(errors, "startTime", "shift-start")} />
              </Field>
              <Field id="shift-end" label={flexible ? "Window closes" : "End time"} error={errors.endTime}>
                <div className="flex items-center gap-2">
                  <Input id="shift-end" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className="flex-1" {...errorProps(errors, "endTime", "shift-end")} />
                  {hours?.crossesMidnight && <Badge variant="secondary">Overnight</Badge>}
                </div>
              </Field>
            </div>
            {flexible && (
              <div className="grid gap-3 sm:grid-cols-3">
                <DurationField id="shift-required" label="Required hours" value={required} onChange={setRequired} error={errors.requiredMinutes} />
                <Field id="shift-core-start" label="Core starts (optional)" error={errors.coreStart}>
                  <Input id="shift-core-start" type="time" value={coreStart} onChange={(e) => setCoreStart(e.target.value)} {...errorProps(errors, "coreStart", "shift-core-start")} />
                </Field>
                <Field id="shift-core-end" label="Core ends (optional)" error={errors.coreEnd}>
                  <Input id="shift-core-end" type="time" value={coreEnd} onChange={(e) => setCoreEnd(e.target.value)} {...errorProps(errors, "coreEnd", "shift-core-end")} />
                </Field>
              </div>
            )}
          </Section>

          <Section title="Break and working hours">
            <div className="grid gap-3 sm:grid-cols-2">
              <DurationField id="shift-break" label="Break duration" value={breakMinutes} onChange={setBreakMinutes} error={errors.scheduledBreakMinutes} />
              <Field id="shift-break-type" label="Break type">
                <select id="shift-break-type" className={selectClass} value={breakPaid ? "paid" : "unpaid"} onChange={(e) => setBreakPaid(e.target.value === "paid")}>
                  <option value="unpaid">Unpaid</option>
                  <option value="paid">Paid</option>
                </select>
              </Field>
            </div>
            <p className="rounded-md bg-muted px-3 py-2 text-sm" aria-live="polite">
              {hours ? (
                <>
                  Working hours: <span className="font-semibold">{formatMinutes(hours.netWorkingMinutes)}</span>
                  {flexible ? " a day, inside the window" : ""}
                </>
              ) : (
                "Enter a start and an end time to see the working hours."
              )}
            </p>
          </Section>

          <div className="grid gap-3 rounded-md border p-3">
            <Button type="button" variant="ghost" className="-m-1 justify-between" onClick={() => setAdvancedOpen((open) => !open)} aria-expanded={advancedOpen} aria-controls="shift-advanced">
              Advanced attendance rules
              {advancedOpen ? <ChevronUp /> : <ChevronDown />}
            </Button>
            {advancedOpen && (
              <div id="shift-advanced" className="grid gap-3">
                <p className="text-xs text-muted-foreground">Leave a field empty to use the company rules.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <DurationField id="shift-grace-in" label="Late arrival grace" value={graceIn} onChange={setGraceIn} error={errors.graceInMinutes} />
                  <DurationField id="shift-grace-out" label="Early departure grace" value={graceOut} onChange={setGraceOut} error={errors.graceOutMinutes} />
                  <DurationField id="shift-half" label="Minimum half-day hours" value={halfDay} onChange={setHalfDay} error={errors.halfDayMinutes} />
                  <DurationField id="shift-full" label="Minimum full-day hours" value={fullDay} onChange={setFullDay} error={errors.fullDayMinutes} />
                  <DurationField id="shift-early-in" label="Early Clock In" hint="Before shift start" value={earlyIn} onChange={setEarlyIn} error={errors.earlyClockInMinutes} />
                  <DurationField id="shift-auto-out" label="Automatic Clock Out" hint="After shift end" value={autoOut} onChange={setAutoOut} error={errors.autoClockOutMinutes} />
                </div>
              </div>
            )}
          </div>

          <Section title="Apply from">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="shift-from" label="Date" error={errors.effectiveFrom} hint={shift ? undefined : "The shift is used from this date."}>
                <Input id="shift-from" type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} {...errorProps(errors, "effectiveFrom", "shift-from")} />
              </Field>
              {shift && (
                <Field id="shift-reason" label="Reason (optional)" error={errors.changeReason}>
                  <Input id="shift-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
                </Field>
              )}
            </div>
          </Section>

          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : shift ? "Save changes" : "Create shift"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
