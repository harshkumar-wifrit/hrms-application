"use client";

import { useEffect, useState } from "react";
import { MoreHorizontal, Users } from "lucide-react";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { dayLabel, timingLabel, type ShiftRef } from "../shift-types";
import { DetailsDialog, EndAssignmentDialog, HistoryDialog, endLabel } from "./assignment-dialogs";
import { STATUS_LABEL, type AssignmentRow, type AssignmentStatus, type AssignmentTable } from "./assignment-types";
import type { RosterOptions } from "./roster-dialogs";

const selectClass = "h-9 rounded-md border bg-background px-3 text-sm";
const PAGE_SIZE = 25;

const shortDate = (iso: string) => dayLabel(iso, { day: "numeric", month: "short", year: "numeric" });

/** What a row's shift column says: the shift's name, marked as the default, or the rotation, or Not Assigned. */
function ShiftName({ row }: { row: AssignmentRow }) {
  if (!row.shown) return <span className="text-muted-foreground">Not Assigned</span>;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="font-medium">{row.shown.name}</span>
      {row.shown.kind === "default" && <Badge variant="outline">Default</Badge>}
      {row.shown.kind === "rotation" && <span className="text-xs text-muted-foreground">Rotation</span>}
    </span>
  );
}

function timingText(row: AssignmentRow): string {
  if (!row.shown) return "—";
  if (row.shown.kind === "rotation") return "Rotating pattern";
  return row.shown.timing ? timingLabel(row.shown.timing) : "—";
}

const STATUS_VARIANT: Record<AssignmentStatus, "default" | "outline" | "secondary"> = {
  active: "default",
  upcoming: "outline",
  ended: "secondary",
  unassigned: "outline",
};

function StatusBadge({ status }: { status: AssignmentStatus }) {
  return <Badge variant={STATUS_VARIANT[status]} className={status === "unassigned" ? "text-muted-foreground" : ""}>{STATUS_LABEL[status]}</Badge>;
}

type Dialog = { kind: "details" | "history" | "end"; row: AssignmentRow } | null;

export type AssignmentsViewProps = {
  options: RosterOptions;
  canAssign: boolean;
  /** Bumped by the shell after a change, so the table reloads. */
  refreshKey: number;
  /** "Change shift" on a row: the shell opens the change dialog for this person. */
  onChangeShift: (row: AssignmentRow) => void;
};

export function AssignmentsView({ options, canAssign, refreshKey, onChangeShift }: AssignmentsViewProps) {
  const [q, setQ] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [shiftId, setShiftId] = useState("");
  const [status, setStatus] = useState<"" | AssignmentStatus>("");
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState<Dialog>(null);

  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (q.trim()) params.set("q", q.trim());
  if (departmentId) params.set("departmentId", departmentId);
  if (branchId) params.set("branchId", branchId);
  if (shiftId) params.set("shiftId", shiftId);
  if (status) params.set("status", status);
  const table = useApiResource<AssignmentTable>(`/api/roster/assignment-table?${params.toString()}`);
  const { reload } = table;

  // A change made in the shell (assign, change shift) reloads the table without losing the filters or the page.
  useEffect(() => {
    if (refreshKey > 0) reload();
  }, [refreshKey, reload]);

  const filter = (set: (value: string) => void) => (value: string) => {
    set(value);
    setPage(1);
  };
  const data = table.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const today = data?.today ?? options.today;
  const hasFilters = Boolean(q || departmentId || branchId || shiftId || status);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <label className="sr-only" htmlFor="assign-q">
          Search employees
        </label>
        <Input id="assign-q" placeholder="Search by name or code" value={q} onChange={(e) => filter(setQ)(e.target.value)} />
        <label className="sr-only" htmlFor="assign-dept">
          Department
        </label>
        <select id="assign-dept" className={selectClass} value={departmentId} onChange={(e) => filter(setDepartmentId)(e.target.value)}>
          <option value="">All departments</option>
          {options.departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="assign-branch">
          Branch
        </label>
        <select id="assign-branch" className={selectClass} value={branchId} onChange={(e) => filter(setBranchId)(e.target.value)}>
          <option value="">All branches</option>
          {options.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="assign-shift">
          Shift
        </label>
        <select id="assign-shift" className={selectClass} value={shiftId} onChange={(e) => filter(setShiftId)(e.target.value)}>
          <option value="">All shifts</option>
          {options.shifts.map((s: ShiftRef) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="assign-status">
          Status
        </label>
        <select id="assign-status" className={selectClass} value={status} onChange={(e) => {
            setStatus(e.target.value as "" | AssignmentStatus);
            setPage(1);
          }}>
          <option value="">All statuses</option>
          {(["active", "upcoming", "ended", "unassigned"] as const).map((value) => (
            <option key={value} value={value}>
              {STATUS_LABEL[value]}
            </option>
          ))}
        </select>
      </div>

      {table.failure?.kind === "forbidden" && <ForbiddenState />}
      {table.failure?.kind === "error" && <ErrorState message={table.failure.message} onRetry={table.reload} />}
      {!data && !table.failure && <LoadingState />}
      {data && data.rows.length === 0 && (
        <EmptyState icon={Users} title={hasFilters ? "No one matches these filters" : "Nobody to show"} description={hasFilters ? "Try another search or filter." : "No one in your scope has a shift yet."} />
      )}

      {data && data.rows.length > 0 && (
        <>
          <Card className="hidden p-0 md:block">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Code</TableHead>
                    <TableHead>Shift</TableHead>
                    <TableHead>Shift timing</TableHead>
                    <TableHead>Effective from</TableHead>
                    <TableHead>Effective to</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.map((row) => (
                    <TableRow key={row.employee.id}>
                      <TableCell className="font-medium">{row.employee.name}</TableCell>
                      <TableCell className="text-muted-foreground">{row.employee.code}</TableCell>
                      <TableCell><ShiftName row={row} /></TableCell>
                      <TableCell className="whitespace-nowrap">{timingText(row)}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.assignment ? shortDate(row.assignment.effectiveFrom) : <span className="text-muted-foreground">Not Assigned</span>}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.assignment ? endLabel(row.assignment.effectiveTo) : <span className="text-muted-foreground">Not Assigned</span>}</TableCell>
                      <TableCell><StatusBadge status={row.status} /></TableCell>
                      <TableCell className="text-right">
                        <RowActions row={row} canAssign={canAssign} onAction={(kind) => setDialog({ kind, row })} onChangeShift={onChangeShift} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </Card>

          <ul className="grid gap-3 md:hidden">
            {data.rows.map((row) => (
              <li key={row.employee.id}>
                <Card className="gap-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium">{row.employee.name}</div>
                      <div className="text-xs text-muted-foreground">{row.employee.code}</div>
                    </div>
                    <StatusBadge status={row.status} />
                  </div>
                  <dl className="grid grid-cols-2 gap-2 text-sm">
                    <div className="col-span-2">
                      <dt className="text-xs text-muted-foreground">Shift</dt>
                      <dd><ShiftName row={row} /></dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Shift timing</dt>
                      <dd>{timingText(row)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">Effective</dt>
                      <dd>
                        {row.assignment ? (
                          <>
                            {shortDate(row.assignment.effectiveFrom)} – {endLabel(row.assignment.effectiveTo)}
                          </>
                        ) : (
                          <span className="text-muted-foreground">Not Assigned</span>
                        )}
                      </dd>
                    </div>
                  </dl>
                  <div className="flex justify-end">
                    <RowActions row={row} canAssign={canAssign} onAction={(kind) => setDialog({ kind, row })} onChangeShift={onChangeShift} />
                  </div>
                </Card>
              </li>
            ))}
          </ul>

          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              {data.total} {data.total === 1 ? "person" : "people"} · page {data.page} of {pages}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        </>
      )}

      {dialog?.kind === "details" && <DetailsDialog row={dialog.row} today={today} onClose={() => setDialog(null)} />}
      {dialog?.kind === "history" && <HistoryDialog row={dialog.row} today={today} onClose={() => setDialog(null)} />}
      {dialog?.kind === "end" && dialog.row.assignment && (
        <EndAssignmentDialog
          employeeName={dialog.row.employee.name}
          assignment={dialog.row.assignment}
          today={today}
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

/**
 * The row's actions. Change and End need `roster:assign` for the person; End only applies to an active, open-ended
 * assignment (the server refuses the others), so the rest are shown but disabled with the reason.
 */
function RowActions({ row, canAssign, onAction, onChangeShift }: { row: AssignmentRow; canAssign: boolean; onAction: (kind: "details" | "history" | "end") => void; onChangeShift: (row: AssignmentRow) => void }) {
  const endable = canAssign && row.status === "active" && row.assignment !== null && row.assignment.effectiveTo === null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" size="sm" aria-label={`Actions for ${row.employee.name}`} />}>
        <MoreHorizontal />
        Actions
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onAction("details")}>View details</DropdownMenuItem>
        {canAssign && <DropdownMenuItem onClick={() => onChangeShift(row)}>Change shift</DropdownMenuItem>}
        <DropdownMenuItem disabled={!endable} onClick={() => onAction("end")} title={endable ? undefined : "Only an active assignment with no end date can be ended"}>
          End assignment
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction("history")}>Assignment history</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
