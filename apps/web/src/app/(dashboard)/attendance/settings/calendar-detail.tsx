"use client";

import { useState } from "react";
import { ArrowLeft, Download, FileDown, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import type { HolidayAssignmentView, HolidayCalendarView, HolidayView } from "@hrms/shared";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "@/components/states";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Field } from "@/app/(dashboard)/settings/field";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { apiClient } from "@/lib/api-client";
import { formatHolidayDate, formatHolidayRange, holidayWeekday } from "@/lib/holiday-format";
import { AssignmentDialog, HolidayDialog, RevokePickDialog } from "./calendar-dialogs";
import { downloadHolidayCsv, holidayExportPath, holidayTemplatePath } from "./holiday-files";
import { HolidayImportDialog } from "./holiday-import-panel";
import { messageOf, type HolidayOptions } from "./holiday-types";

type FuturePick = { id: string; date: string; holidayId: string; holidayName: string; employee: { id: string; name: string; code: string | null } };

/** A consequential action behind a confirmation: publish, remove a holiday, remove an assignment. */
type Confirm = { title: string; description: string; action: string; destructive?: boolean; run: () => Promise<unknown>; done: string };

export function CalendarDetail({
  calendarId,
  options,
  onBack,
  openImport = false,
}: {
  calendarId: string;
  options: HolidayOptions;
  onBack: () => void;
  /** Open the import dialog at once (the list's "Import calendar" action lands here). */
  openImport?: boolean;
}) {
  const detail = useApiResource<{ item: HolidayCalendarView }>(`/api/holidays/calendars/${calendarId}`);
  const picks = useApiResource<{ items: FuturePick[] }>(`/api/holidays/calendars/${calendarId}/picks`);
  const [editing, setEditing] = useState<HolidayView | "new" | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [ending, setEnding] = useState<HolidayAssignmentView | null>(null);
  const [revoking, setRevoking] = useState<FuturePick | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [importing, setImporting] = useState(openImport);
  const [exporting, setExporting] = useState(false);

  const reload = () => {
    detail.reload();
    picks.reload();
  };

  const back = (
    <Button variant="ghost" size="sm" className="w-fit" onClick={onBack}>
      <ArrowLeft /> All calendars
    </Button>
  );
  if (detail.failure?.kind === "forbidden") return <ForbiddenState />;
  if (detail.failure)
    return (
      <div className="flex flex-col gap-3">
        {back}
        <ErrorState message={detail.failure.message} onRetry={detail.reload} />
      </div>
    );
  if (!detail.data) return <LoadingState />;

  const calendar = detail.data.item;
  const published = calendar.status === "published";
  const today = options.today;
  const run = (c: Confirm) => {
    setProblem(null);
    setConfirm(c);
  };

  return (
    <div className="flex flex-col gap-5">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold">
            {calendar.name}
            <Badge variant={published ? "default" : "outline"}>{published ? "Published" : "Draft"}</Badge>
            {calendar.isDefault && <Badge variant="secondary">Company default</Badge>}
          </h2>
          <p className="text-sm text-muted-foreground">
            {calendar.year} · {published ? "Applies to employees now: changes take effect at once." : "A draft affects nobody until it is published."}
          </p>
        </div>
        {!published && (
          <Button
            onClick={() =>
              run({
                title: `Publish ${calendar.name}?`,
                description:
                  calendar.assignments.length === 0
                    ? "It has no branch or company-default assignment yet, so publishing makes it apply to nobody. You can assign it afterwards."
                    : `It applies at once to ${calendar.assignments.map((a) => a.branchName ?? "the company default").join(", ")}. Publishing is refused if it overlaps another published calendar of the same branch, reaches a locked attendance period, or would invalidate employees' picks.`,
                action: "Publish",
                run: () => apiClient(`/api/holidays/calendars/${calendar.id}/publish`, { method: "POST" }),
                done: `${calendar.name} published`,
              })
            }
          >
            Publish
          </Button>
        )}
      </div>

      <AllowanceForm calendar={calendar} onSaved={reload} />

      {/* Holidays */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>Holidays</CardTitle>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus /> Add holiday
            </Button>
            <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
              <Upload /> Import holidays
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={exporting}
              aria-busy={exporting}
              onClick={async () => {
                setExporting(true);
                await downloadHolidayCsv(holidayExportPath(calendar.id), `${calendar.name} exported`);
                setExporting(false);
              }}
            >
              <Download /> {exporting ? "Exporting…" : "Export holidays"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void downloadHolidayCsv(holidayTemplatePath(calendar.year, "blank"), `Blank template for ${calendar.year} downloaded`)}>
              <FileDown /> Blank template
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void downloadHolidayCsv(holidayTemplatePath(calendar.year, "sample"), `Illustrative sample for ${calendar.year} downloaded`)}>
              <FileDown /> Sample CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {calendar.holidays.length === 0 ? (
            <EmptyState title="No holidays yet" description="Add them one by one, or use Import holidays with a CSV file. The import dialog explains the columns and offers a blank template." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Kind</TableHead>
                  <TableHead className="text-right">Picks</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {calendar.holidays.map((holiday) => (
                  <TableRow key={holiday.id}>
                    <TableCell className="whitespace-nowrap">
                      {formatHolidayDate(holiday.date)} <span className="text-muted-foreground">{holidayWeekday(holiday.date)}</span>
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <span className="font-medium">{holiday.name}</span>
                      {holiday.note && <span className="block text-xs text-muted-foreground">{holiday.note}</span>}
                    </TableCell>
                    <TableCell>
                      <Badge variant={holiday.kind === "mandatory" ? "secondary" : "outline"}>{holiday.kind === "mandatory" ? "Mandatory" : "Optional"}</Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{holiday.kind === "optional" ? holiday.activePicks : "—"}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button size="icon-sm" variant="ghost" onClick={() => setEditing(holiday)} aria-label={`Edit ${holiday.name}`}>
                          <Pencil />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={`Remove ${holiday.name}`}
                          onClick={() =>
                            run({
                              title: `Remove ${holiday.name}?`,
                              description: published
                                ? `${formatHolidayDate(holiday.date)} stops being a holiday for everyone this calendar covers. Refused if the date is in a locked attendance period or employees picked it.`
                                : "It is removed from this draft.",
                              action: "Remove",
                              destructive: true,
                              run: () => apiClient(`/api/holidays/holidays/${holiday.id}`, { method: "DELETE" }),
                              done: `${holiday.name} removed`,
                            })
                          }
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {/* Assignments */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>Where it applies</CardTitle>
          <Button size="sm" variant="outline" onClick={() => setAssigning(true)}>
            <Plus /> Assign
          </Button>
        </CardHeader>
        <CardContent>
          {calendar.assignments.length === 0 ? (
            <p className="text-sm text-muted-foreground">Not assigned to any branch, nor as the company default.</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {calendar.assignments.map((assignment) => {
                const inForce = published && assignment.active && assignment.effectiveFrom <= today;
                return (
                  <li key={assignment.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                    <div>
                      <p className="font-medium">{assignment.branchName ?? "Company default (fallback)"}</p>
                      <p className="text-muted-foreground">{formatHolidayRange(assignment.effectiveFrom, assignment.effectiveTo)}</p>
                    </div>
                    {inForce ? (
                      <Button size="sm" variant="outline" onClick={() => setEnding(assignment)}>
                        End early…
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          run({
                            title: "Remove this assignment?",
                            description: published ? "It has not started yet; removing it changes no history." : "It is removed from this draft.",
                            action: "Remove",
                            destructive: true,
                            run: () => apiClient(`/api/holidays/assignments/${assignment.id}`, { method: "PATCH", body: { effectiveTo: null } }),
                            done: "Assignment removed",
                          })
                        }
                      >
                        Remove
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* Future picks: the reservations a change may conflict with */}
      <Card>
        <CardHeader>
          <CardTitle>Employees&apos; upcoming optional-holiday picks</CardTitle>
        </CardHeader>
        <CardContent>
          {picks.failure && <ErrorState message={picks.failure.kind === "error" ? picks.failure.message : "Not allowed"} onRetry={picks.reload} />}
          {!picks.data && !picks.failure && <LoadingState count={2} />}
          {picks.data && picks.data.items.length === 0 && <p className="text-sm text-muted-foreground">No upcoming picks.</p>}
          {picks.data && picks.data.items.length > 0 && (
            <>
              <p className="mb-2 text-sm text-muted-foreground">
                A change that would make a pick invalid (moving or removing its holiday, a lower allowance, a new assignment) is refused until the pick is
                revoked here. Consumed picks are never touched.
              </p>
              <ul className="divide-y rounded-lg border">
                {picks.data.items.map((pick) => (
                  <li key={pick.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                    <span>
                      <span className="font-medium">{pick.employee.name}</span>
                      {pick.employee.code && <span className="text-muted-foreground"> ({pick.employee.code})</span>} · {pick.holidayName},{" "}
                      {formatHolidayDate(pick.date)}
                    </span>
                    <Button size="sm" variant="outline" onClick={() => setRevoking(pick)}>
                      Revoke…
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </CardContent>
      </Card>

      {editing && (
        <HolidayDialog
          calendar={calendar}
          holiday={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      {importing && <HolidayImportDialog calendar={calendar} onClose={() => setImporting(false)} onImported={reload} />}
      {assigning && (
        <AssignmentDialog
          calendar={calendar}
          branches={options.branches}
          onClose={() => setAssigning(false)}
          onSaved={() => {
            setAssigning(false);
            reload();
          }}
        />
      )}
      {ending && (
        <EndAssignmentDialog
          assignment={ending}
          onClose={() => setEnding(null)}
          onSaved={() => {
            setEnding(null);
            reload();
          }}
        />
      )}
      {revoking && (
        <RevokePickDialog
          pick={revoking}
          onClose={() => setRevoking(null)}
          onSaved={() => {
            setRevoking(null);
            reload();
          }}
        />
      )}
      {confirm && (
        <ConfirmDialog
          confirm={confirm}
          problem={problem}
          onProblem={setProblem}
          onClose={() => setConfirm(null)}
          onDone={() => {
            setConfirm(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function ConfirmDialog({
  confirm,
  problem,
  onProblem,
  onClose,
  onDone,
}: {
  confirm: Confirm;
  problem: string | null;
  onProblem: (message: string | null) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    if (busy) return;
    setBusy(true);
    onProblem(null);
    try {
      await confirm.run();
      toast.success(confirm.done);
      onDone();
    } catch (err) {
      onProblem(messageOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
          <AlertDialogDescription>{confirm.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button variant={confirm.destructive ? "destructive" : "default"} onClick={() => void go()} disabled={busy}>
            {busy ? "Working…" : confirm.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AllowanceForm({ calendar, onSaved }: { calendar: HolidayCalendarView; onSaved: () => void }) {
  const [name, setName] = useState(calendar.name);
  const [allowance, setAllowance] = useState(String(calendar.optionalAllowance));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = name !== calendar.name || allowance !== String(calendar.optionalAllowance);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !changed) return;
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      if (name !== calendar.name) body.name = name;
      if (allowance !== String(calendar.optionalAllowance)) body.optionalAllowance = allowance.trim() === "" ? Number.NaN : Number(allowance);
      await apiClient(`/api/holidays/calendars/${calendar.id}`, { method: "PATCH", body });
      toast.success("Calendar updated");
      onSaved();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="pt-4">
        <form onSubmit={save} className="flex flex-wrap items-end gap-3" noValidate>
          <Field id="detail-name" label="Calendar name" className="min-w-56 flex-1 space-y-1.5">
            <Input id="detail-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
          <Field id="detail-allowance" label="Optional holidays per employee per year" className="w-full space-y-1.5 sm:w-64">
            <Input id="detail-allowance" inputMode="numeric" value={allowance} onChange={(e) => setAllowance(e.target.value)} aria-describedby="detail-allowance-hint" />
          </Field>
          <Button type="submit" variant="outline" disabled={busy || !changed}>
            {busy ? "Saving…" : "Save"}
          </Button>
          <p id="detail-allowance-hint" className="basis-full text-xs text-muted-foreground">
            Counted per calendar year across every branch an employee works in; it never resets on a transfer.
          </p>
          {error && (
            <p role="alert" className="basis-full text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function EndAssignmentDialog({ assignment, onClose, onSaved }: { assignment: HolidayAssignmentView; onClose: () => void; onSaved: () => void }) {
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient(`/api/holidays/assignments/${assignment.id}`, { method: "PATCH", body: { effectiveTo: to } });
      toast.success("Assignment ended");
      onSaved();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>End {assignment.branchName ?? "the company default"} early</DialogTitle>
            <DialogDescription>
              It has been in force, so it is ended rather than deleted: earlier dates keep this calendar. Refused if the days it gives up are in a locked
              attendance period or employees picked holidays on them.
            </DialogDescription>
          </DialogHeader>
          <Field id="end-to" label="Last day it applies" error={error ?? undefined}>
            <Input id="end-to" type="date" min={assignment.effectiveFrom} max={assignment.effectiveTo} value={to} onChange={(e) => setTo(e.target.value)} autoFocus aria-invalid={Boolean(error)} aria-describedby={error ? "end-to-error" : undefined} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !to}>
              {busy ? "Saving…" : "End assignment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
