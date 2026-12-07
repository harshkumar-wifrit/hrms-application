"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Field } from "@/app/(dashboard)/settings/field";
import { apiClient } from "@/lib/api-client";
import { dayLabel, type BranchZone, type DefaultItem, type RotationItem, type ShiftItem } from "../shift-types";
import { FormError, useSubmit } from "./calendar-dialogs";

const selectClass = "h-9 w-full rounded-md border bg-background px-3 text-sm";

export const errorProps = (errors: Record<string, string | undefined>, field: string, id: string) => ({
  "aria-invalid": Boolean(errors[field]),
  "aria-describedby": errors[field] ? `${id}-error` : undefined,
});

type StepDraft = { key: number; shiftId: string; days: string };
let nextStepKey = 1;

/** Create or edit a DRAFT rotation: an ordered cycle of shift or off steps from an anchor date (day 1). */
export function RotationDialog({ rotation, shifts, today, onClose, onSaved }: { rotation?: RotationItem; shifts: ShiftItem[]; today: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(rotation?.name ?? "");
  const [anchorDate, setAnchorDate] = useState(rotation?.anchorDate ?? today);
  const [steps, setSteps] = useState<StepDraft[]>(
    rotation?.steps.map((step) => ({ key: nextStepKey++, shiftId: step.shiftId ?? "", days: String(step.days) })) ?? [
      { key: nextStepKey++, shiftId: shifts[0]?.id ?? "", days: "5" },
      { key: nextStepKey++, shiftId: "", days: "2" },
    ],
  );
  const { errors, busy, run } = useSubmit();
  const active = shifts.filter((shift) => shift.status === "active");
  const cycle = steps.reduce((sum, step) => sum + (Number(step.days) || 0), 0);

  const update = (key: number, patch: Partial<StepDraft>) => setSteps((current) => current.map((step) => (step.key === key ? { ...step, ...patch } : step)));
  const move = (index: number, by: number) =>
    setSteps((current) => {
      const next = [...current];
      const [step] = next.splice(index, 1);
      if (step) next.splice(index + by, 0, step);
      return next;
    });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const body = { name, anchorDate, steps: steps.map((step) => ({ shiftId: step.shiftId || null, days: Number(step.days) })) };
      if (rotation) await apiClient(`/api/shifts/rotations/${rotation.id}`, { method: "PATCH", body });
      else await apiClient("/api/shifts/rotations", { method: "POST", body });
      toast.success(rotation ? "Rotation draft saved" : "Rotation created as a draft");
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{rotation ? `Edit ${rotation.name}` : "New rotation pattern"}</DialogTitle>
            <DialogDescription>Day 1 of the cycle is the anchor date; the cycle repeats from there. A draft can be edited; publish it to assign it.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="rot-name" label="Name" error={errors.name}>
              <Input id="rot-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus {...errorProps(errors, "name", "rot-name")} />
            </Field>
            <Field id="rot-anchor" label="Anchor date (day 1)" error={errors.anchorDate}>
              <Input id="rot-anchor" type="date" value={anchorDate} onChange={(e) => setAnchorDate(e.target.value)} {...errorProps(errors, "anchorDate", "rot-anchor")} />
            </Field>
          </div>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">Steps, in order</legend>
            {steps.map((step, index) => (
              <div key={step.key} className="grid grid-cols-[1fr_5rem_auto] items-center gap-2">
                <label className="sr-only" htmlFor={`rot-step-${step.key}`}>
                  Step {index + 1} shift
                </label>
                <select id={`rot-step-${step.key}`} className={selectClass} value={step.shiftId} onChange={(e) => update(step.key, { shiftId: e.target.value })}>
                  <option value="">Off (rest day)</option>
                  {active.map((shift) => (
                    <option key={shift.id} value={shift.id}>
                      {shift.code} · {shift.name}
                    </option>
                  ))}
                </select>
                <label className="sr-only" htmlFor={`rot-days-${step.key}`}>
                  Step {index + 1} days
                </label>
                <Input id={`rot-days-${step.key}`} inputMode="numeric" value={step.days} onChange={(e) => update(step.key, { days: e.target.value })} />
                <div className="flex">
                  <Button type="button" variant="ghost" size="icon" aria-label={`Move step ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>
                    <ArrowUp />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Move step ${index + 1} down`} disabled={index === steps.length - 1} onClick={() => move(index, 1)}>
                    <ArrowDown />
                  </Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove step ${index + 1}`} onClick={() => setSteps((current) => current.filter((s) => s.key !== step.key))}>
                    <Trash2 />
                  </Button>
                </div>
              </div>
            ))}
            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setSteps((current) => [...current, { key: nextStepKey++, shiftId: "", days: "1" }])}>
                <Plus /> Add step
              </Button>
              <span className="text-sm text-muted-foreground">Cycle: {cycle} days</span>
            </div>
            {errors.steps && <p className="text-xs text-destructive">{errors.steps}</p>}
          </fieldset>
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

/** Set the company default shift, or a branch's own, from a date. */
export function DefaultDialog({ shifts, branches, today, onClose, onSaved }: { shifts: ShiftItem[]; branches: BranchZone[]; today: string; onClose: () => void; onSaved: () => void }) {
  const active = shifts.filter((shift) => shift.status === "active");
  const [branchId, setBranchId] = useState("");
  const [shiftId, setShiftId] = useState(active[0]?.id ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await apiClient("/api/shifts/defaults", { method: "PUT", body: { branchId: branchId || null, shiftId, effectiveFrom } });
      toast.success("Default shift set");
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Set a default shift</DialogTitle>
            <DialogDescription>Applies to people with no assignment and no one-day change. A branch default wins over the company default.</DialogDescription>
          </DialogHeader>
          <Field id="def-scope" label="Applies to" error={errors.branchId}>
            <select id="def-scope" className={selectClass} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">The whole company</option>
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name} ({branch.legalEntityName})
                </option>
              ))}
            </select>
          </Field>
          <Field id="def-shift" label="Shift" error={errors.shiftId}>
            <select id="def-shift" className={selectClass} value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
              {active.map((shift) => (
                <option key={shift.id} value={shift.id}>
                  {shift.code} · {shift.name}
                </option>
              ))}
            </select>
          </Field>
          <Field id="def-from" label="Effective from" error={errors.effectiveFrom}>
            <Input id="def-from" type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} {...errorProps(errors, "effectiveFrom", "def-from")} />
          </Field>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !shiftId}>
              {busy ? "Saving…" : "Set default"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const ZONES: readonly string[] = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];

/** A branch's IANA timezone from today or a later date; empty = the company timezone. */
export function TimezoneDialog({ branch, tenantTimezone, today, onClose, onSaved }: { branch: BranchZone; tenantTimezone: string; today: string; onClose: () => void; onSaved: () => void }) {
  const [timezone, setTimezone] = useState(branch.timezone ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await apiClient(`/api/shifts/branch-timezones/${branch.id}`, { method: "PUT", body: { timezone: timezone.trim() || null, effectiveFrom } });
      toast.success(`${branch.name} timezone updated`);
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Timezone of {branch.name}</DialogTitle>
            <DialogDescription>Attendance dates and shift times at this branch use this zone, from the date you choose. Earlier days keep the zone they had.</DialogDescription>
          </DialogHeader>
          <Field id="tz-zone" label="Timezone" error={errors.timezone} hint={`Leave empty to use the company timezone (${tenantTimezone}).`}>
            <Input id="tz-zone" list="tz-zone-options" value={timezone} onChange={(e) => setTimezone(e.target.value)} placeholder="For example Asia/Dubai" autoFocus {...errorProps(errors, "timezone", "tz-zone")} />
          </Field>
          <datalist id="tz-zone-options">
            {ZONES.map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
          <Field id="tz-from" label="Effective from" error={errors.effectiveFrom} hint="Today or later.">
            <Input id="tz-from" type="date" min={today} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} {...errorProps(errors, "effectiveFrom", "tz-from")} />
          </Field>
          <FormError message={errors.form} />
          <DialogFooter>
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

/** A date `days` after an ISO date (UTC arithmetic; the tenant's calendar date is only ever compared as text). */
export const plusDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Spec 49 follow-up: changes the shift of a default that has not started. Dates stay; the change is audited. */
export function CorrectDefaultDialog({ item, shifts, onClose, onSaved }: { item: DefaultItem; shifts: ShiftItem[]; onClose: () => void; onSaved: () => void }) {
  const active = shifts.filter((shift) => shift.status === "active" || shift.id === item.shiftId);
  const [shiftId, setShiftId] = useState(item.shiftId);
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await apiClient(`/api/shifts/defaults/${item.id}`, { method: "PATCH", body: { shiftId } });
      toast.success("Default shift corrected");
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Correct the shift</DialogTitle>
            <DialogDescription>
              {item.branchName ?? "Whole company"}, starting {dayLabel(item.effectiveFrom, { day: "numeric", month: "short", year: "numeric" })}. This default has not started, so only the shift changes. The correction is recorded in the history.
            </DialogDescription>
          </DialogHeader>
          <Field id="cor-shift" label="Shift" error={errors.shiftId}>
            <select id="cor-shift" className={selectClass} value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
              {active.map((shift) => (
                <option key={shift.id} value={shift.id}>
                  {shift.code} · {shift.name}
                </option>
              ))}
            </select>
          </Field>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || shiftId === item.shiftId}>
              {busy ? "Saving…" : "Save correction"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Spec 49 follow-up: removes a default from a date. Earlier days keep it; a not-yet-started one is cancelled instead. */
export function RemoveDefaultDialog({ item, today, onClose, onSaved }: { item: DefaultItem; today: string; onClose: () => void; onSaved: () => void }) {
  const [effectiveFrom, setEffectiveFrom] = useState(item.effectiveFrom > today ? item.effectiveFrom : today);
  const { errors, busy, run } = useSubmit();
  const scheduled = item.effectiveFrom > today;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await apiClient(`/api/shifts/defaults/${item.id}/remove`, { method: "POST", body: { effectiveFrom } });
      toast.success("Default shift removed");
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>Remove the default</DialogTitle>
            <DialogDescription>
              {item.shiftCode} for {item.branchName ?? "the whole company"}. From the date you choose, people with no assignment fall back to the branch default, then the company default. If neither is set, they show as “no schedule”. Days before that date keep this default, and the history is kept.
              {scheduled ? " This default has not started yet, so removing it cancels the change and the default it replaced applies again." : ""}
            </DialogDescription>
          </DialogHeader>
          <Field id="rem-from" label="Remove from" error={errors.effectiveFrom}>
            <input id="rem-from" type="date" className={selectClass} min={today} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
          </Field>
          <FormError message={errors.form} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Keep it
            </Button>
            <Button type="submit" variant="destructive" disabled={busy || !effectiveFrom}>
              {busy ? "Removing…" : "Remove default"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
