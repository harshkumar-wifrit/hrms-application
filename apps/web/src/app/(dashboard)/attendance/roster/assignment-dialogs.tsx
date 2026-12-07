"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Field } from "@/app/(dashboard)/settings/field";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { apiClient } from "@/lib/api-client";
import { dayLabel, timingLabel } from "../shift-types";
import { FormError, useSubmit } from "../settings/calendar-dialogs";
import { FormProblem } from "../settings/holiday-types";
import { STATUS_LABEL, statusOn, type AssignmentRecord, type AssignmentRow } from "./assignment-types";

const shortDate = (iso: string) => dayLabel(iso, { day: "numeric", month: "short", year: "numeric" });

/** "No End Date" for an open-ended assignment, the date otherwise. */
export const endLabel = (effectiveTo: string | null): string => (effectiveTo ? shortDate(effectiveTo) : "No End Date");

/** The shift or rotation a record names. */
const recordName = (record: AssignmentRecord): string => (record.shift ? record.shift.name : record.rotation ? `Rotation · ${record.rotation.name}` : "—");

type Schedule = { status: "scheduled" | "off" | "missing"; source: string | null; shift: { code: string; name: string } | null; holiday: { kind: string; name: string | null } | null };
type HistoryPage = { items: (AssignmentRecord & { reason: string | null })[] };

/** View Details: who, what shift they work now (and whether it is the default), the dates, and today's answer. */
export function DetailsDialog({ row, today, onClose }: { row: AssignmentRow; today: string; onClose: () => void }) {
  const schedule = useApiResource<Schedule>(`/api/roster/schedule?employeeId=${encodeURIComponent(row.employee.id)}&date=${today}`);
  const holiday = schedule.data?.holiday && schedule.data.holiday.kind !== "none" ? schedule.data.holiday : null;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{row.employee.name}</DialogTitle>
          <DialogDescription>
            {row.employee.code}
            {row.employee.departmentName ? ` · ${row.employee.departmentName}` : ""}
            {row.employee.branchName ? ` · ${row.employee.branchName}` : ""}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Shift</dt>
            <dd className="flex flex-wrap items-center gap-2 font-medium">
              {row.shown ? row.shown.name : "Not Assigned"}
              {row.shown?.kind === "default" && <Badge variant="outline">Default</Badge>}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Shift timing</dt>
            <dd>{row.shown?.kind === "rotation" ? "Rotating pattern" : timingLabel(row.shown?.timing ?? null)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Status</dt>
            <dd>{STATUS_LABEL[row.status]}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Assignment dates</dt>
            <dd>
              {row.assignment
                ? `${shortDate(row.assignment.effectiveFrom)} – ${endLabel(row.assignment.effectiveTo)}`
                : "Not Assigned"}
            </dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">Today ({shortDate(today)})</dt>
            <dd>
              {schedule.failure ? (
                <span className="text-destructive">Could not load today&apos;s schedule.</span>
              ) : !schedule.data ? (
                "Loading…"
              ) : schedule.data.status === "scheduled" ? (
                `${schedule.data.shift?.name ?? "—"}${schedule.data.source === "default" ? " (default)" : ""}`
              ) : schedule.data.status === "off" ? (
                "Day off"
              ) : (
                "No shift for today"
              )}
              {holiday && <span className="ml-2 text-amber-700 dark:text-amber-400">Holiday: {holiday.name}</span>}
            </dd>
          </div>
        </dl>
      </DialogContent>
    </Dialog>
  );
}

/** Assignment History: every assignment the person has had, newest first. Nothing is removed from it. */
export function HistoryDialog({ row, today, onClose }: { row: AssignmentRow; today: string; onClose: () => void }) {
  const history = useApiResource<HistoryPage>(`/api/roster/assignments?employeeId=${encodeURIComponent(row.employee.id)}`);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Assignment history · {row.employee.name}</DialogTitle>
          <DialogDescription>Every shift assignment, newest first. Changed or ended assignments keep their dates.</DialogDescription>
        </DialogHeader>
        {history.failure ? (
          <p role="alert" className="text-sm text-destructive">
            Could not load the history. Try again.
          </p>
        ) : !history.data ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : history.data.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No shift has been assigned to this person yet.</p>
        ) : (
          <div className="max-h-[60vh] overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Shift</TableHead>
                  <TableHead>From</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Reason</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.data.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="font-medium">{recordName(item)}</TableCell>
                    <TableCell className="whitespace-nowrap">{shortDate(item.effectiveFrom)}</TableCell>
                    <TableCell className="whitespace-nowrap">{endLabel(item.effectiveTo)}</TableCell>
                    <TableCell>{STATUS_LABEL[statusOn(item, today)]}</TableCell>
                    <TableCell className="text-muted-foreground">{item.reason ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * End Assignment: the last day of an open-ended active assignment. The day after is free, so the default (if any) applies
 * from then. The period up to that day is kept as it was.
 */
export function EndAssignmentDialog({ employeeName, assignment, today, onClose, onDone }: { employeeName: string; assignment: AssignmentRecord; today: string; onClose: () => void; onDone: () => void }) {
  const [endDate, setEndDate] = useState(today >= assignment.effectiveFrom ? today : assignment.effectiveFrom);
  const [reason, setReason] = useState("");
  const { errors, busy, run } = useSubmit();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (!endDate) throw new FormProblem("Choose the last day", "endDate");
      await apiClient(`/api/roster/assignments/${assignment.id}/end`, { method: "POST", body: { endDate, reason: reason || undefined } });
      toast.success(`${employeeName}: assignment ends ${shortDate(endDate)}`);
      onDone();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>End assignment · {employeeName}</DialogTitle>
            <DialogDescription>
              {recordName(assignment)} runs from {shortDate(assignment.effectiveFrom)} with no end date. Choose the last day it applies. Earlier dates are kept.
            </DialogDescription>
          </DialogHeader>
          <Field id="end-date" label="Last day" error={errors.endDate} hint="After this day, the default shift applies, if one is set.">
            <Input id="end-date" type="date" min={assignment.effectiveFrom} value={endDate} onChange={(e) => setEndDate(e.target.value)} aria-invalid={Boolean(errors.endDate)} />
          </Field>
          <Field id="end-reason" label="Reason (optional)" error={errors.reason}>
            <Input id="end-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
          <FormError message={errors.form ?? errors.endDate} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "End assignment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
