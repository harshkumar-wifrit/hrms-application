"use client";

import { useEffect, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Info, ListChecks, Plus, Users } from "lucide-react";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { dayLabel, type RosterDay, type RosterPage as RosterData, type RosterRow } from "../shift-types";
import { AssignmentsView } from "./assignments-view";
import { AssignDialog, BulkAssignDialog, OverrideDialog, type AssignSubject, type RosterOptions } from "./roster-dialogs";

const selectClass = "h-9 rounded-md border bg-background px-3 text-sm";
const PAGE_SIZE = 25;

const addDays = (iso: string, days: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const addMonths = (iso: string, months: number): string => {
  const date = new Date(`${iso.slice(0, 8)}01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 10);
};

/** What a calendar day shows: the shift's name, a day off, or why nothing is scheduled. */
function dayText(day: RosterDay): { label: string; detail: string } {
  if (day.status === "off") return { label: "Off", detail: day.source === "override" ? "Day off (one-day change)" : "Day off" };
  if (day.status === "missing") {
    return { label: "—", detail: day.missingReason === "no_version" ? "The shift has no timing for this date" : "No shift assigned and no default" };
  }
  const source = day.source === "override" ? "one-day change" : day.source === "assignment" ? "assigned" : "default";
  return { label: day.shift?.name ?? "Shift", detail: `${day.shift?.name ?? "Shift"} (${source})` };
}

type View = "assignments" | "calendar";

/** The Roster tab: an assignment table by default, and the weekly / monthly calendar as the second view. */
export function RosterPage({ canAssign }: { canAssign: boolean }) {
  const options = useApiResource<RosterOptions>("/api/roster/options");
  if (options.failure?.kind === "forbidden") return <ForbiddenState />;
  if (options.failure) return <ErrorState message={options.failure.message} onRetry={options.reload} />;
  if (!options.data) return <LoadingState />;
  return <RosterScreen options={options.data} canAssign={canAssign} />;
}

function RosterScreen({ options, canAssign }: { options: RosterOptions; canAssign: boolean }) {
  const [view, setView] = useState<View>("assignments");
  const [assign, setAssign] = useState<{ subject: AssignSubject | null; mode: "assign" | "change" } | null>(null);
  const [bulk, setBulk] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = () => setRefreshKey((current) => current + 1);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="View">
          {(
            [
              { id: "assignments", label: "Assignments", icon: ListChecks },
              { id: "calendar", label: "Calendar", icon: CalendarDays },
            ] as const
          ).map((option) => (
            <Button key={option.id} size="sm" variant={view === option.id ? "default" : "ghost"} aria-pressed={view === option.id} onClick={() => setView(option.id)}>
              <option.icon />
              {option.label}
            </Button>
          ))}
        </div>
        {canAssign && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setAssign({ subject: null, mode: "assign" })}>
              <Plus /> Assign shift
            </Button>
            <Button variant="outline" onClick={() => setBulk(true)}>
              <Users /> Bulk assign
            </Button>
          </div>
        )}
      </div>

      {view === "assignments" ? (
        <AssignmentsView
          options={options}
          canAssign={canAssign}
          refreshKey={refreshKey}
          onChangeShift={(row) => setAssign({ subject: { id: row.employee.id, name: row.employee.name }, mode: "change" })}
        />
      ) : (
        <CalendarView
          options={options}
          canAssign={canAssign}
          refreshKey={refreshKey}
          onAssign={(row) => setAssign({ subject: { id: row.employee.id, name: row.employee.name }, mode: "assign" })}
          onSaved={refresh}
        />
      )}

      {assign && (
        <AssignDialog
          subject={assign.subject}
          mode={assign.mode}
          options={options}
          onClose={() => setAssign(null)}
          onDone={() => {
            setAssign(null);
            refresh();
          }}
        />
      )}
      {bulk && (
        <BulkAssignDialog
          options={options}
          onClose={() => setBulk(false)}
          onDone={() => {
            setBulk(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

type CalendarProps = {
  options: RosterOptions;
  canAssign: boolean;
  refreshKey: number;
  onAssign: (row: RosterRow) => void;
  onSaved: () => void;
};

/** The weekly and monthly calendar: each person's day, with one-day changes and holidays. Unchanged in what it decides. */
function CalendarView({ options, canAssign, refreshKey, onAssign, onSaved }: CalendarProps) {
  const [view, setView] = useState<"week" | "month">("week");
  const [date, setDate] = useState(options.today);
  const [q, setQ] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [shiftId, setShiftId] = useState("");
  const [page, setPage] = useState(1);
  const [changing, setChanging] = useState<{ row: RosterRow; day: RosterDay } | null>(null);

  const params = new URLSearchParams({ view, date, page: String(page), pageSize: String(PAGE_SIZE) });
  if (q.trim()) params.set("q", q.trim());
  if (departmentId) params.set("departmentId", departmentId);
  if (branchId) params.set("branchId", branchId);
  if (shiftId) params.set("shiftId", shiftId);
  const roster = useApiResource<RosterData>(`/api/roster?${params.toString()}`);
  const data = roster.data;
  const { reload } = roster;

  useEffect(() => {
    if (refreshKey > 0) reload();
  }, [refreshKey, reload]);

  const move = (by: number) => {
    setDate((current) => (view === "week" ? addDays(current, 7 * by) : addMonths(current, by)));
    setPage(1);
  };
  const filter = (set: (value: string) => void) => (value: string) => {
    set(value);
    setPage(1);
  };
  const period = data
    ? view === "week"
      ? `${dayLabel(data.from, { day: "numeric", month: "short" })} – ${dayLabel(data.to, { day: "numeric", month: "short", year: "numeric" })}`
      : dayLabel(data.from, { month: "long", year: "numeric" })
    : "";
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Period">
          {(["week", "month"] as const).map((option) => (
            <Button key={option} size="sm" variant={view === option ? "default" : "ghost"} aria-pressed={view === option} onClick={() => { setView(option); setPage(1); }}>
              {option === "week" ? "Week" : "Month"}
            </Button>
          ))}
        </div>
        <Button variant="outline" size="icon" aria-label={view === "week" ? "Previous week" : "Previous month"} onClick={() => move(-1)}>
          <ChevronLeft />
        </Button>
        <Button variant="outline" size="sm" onClick={() => { setDate(options.today); setPage(1); }}>
          Today
        </Button>
        <Button variant="outline" size="icon" aria-label={view === "week" ? "Next week" : "Next month"} onClick={() => move(1)}>
          <ChevronRight />
        </Button>
        <span className="text-sm font-medium" aria-live="polite">
          {period}
        </span>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <label className="sr-only" htmlFor="roster-q">
          Search people
        </label>
        <Input id="roster-q" placeholder="Search by name or code" value={q} onChange={(e) => filter(setQ)(e.target.value)} />
        <label className="sr-only" htmlFor="roster-dept">
          Department
        </label>
        <select id="roster-dept" className={selectClass} value={departmentId} onChange={(e) => filter(setDepartmentId)(e.target.value)}>
          <option value="">All departments</option>
          {options.departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="roster-branch">
          Branch
        </label>
        <select id="roster-branch" className={selectClass} value={branchId} onChange={(e) => filter(setBranchId)(e.target.value)}>
          <option value="">All branches</option>
          {options.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="roster-shift">
          Shift
        </label>
        <select id="roster-shift" className={selectClass} value={shiftId} onChange={(e) => filter(setShiftId)(e.target.value)}>
          <option value="">All shifts</option>
          {options.shifts.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>

      <p className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        Weekly offs are not set up yet, so a day shows as off only for a rotation or a one-day change.
      </p>

      {roster.failure?.kind === "forbidden" && <ForbiddenState />}
      {roster.failure?.kind === "error" && <ErrorState message={roster.failure.message} onRetry={roster.reload} />}
      {!data && !roster.failure && <LoadingState />}
      {data && data.rows.length === 0 && <EmptyState icon={Users} title="Nobody to show" description="No one in your scope matches these filters." />}
      {data && data.rows.length > 0 && (
        <>
          <DesktopRoster data={data} canAssign={canAssign} onAssign={onAssign} onDay={(row, day) => setChanging({ row, day })} />
          <MobileRoster data={data} canAssign={canAssign} onAssign={onAssign} onDay={(row, day) => setChanging({ row, day })} />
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

      {changing && (
        <OverrideDialog
          row={changing.row}
          day={changing.day}
          options={options}
          onClose={() => setChanging(null)}
          onDone={() => {
            setChanging(null);
            onSaved();
          }}
        />
      )}
    </div>
  );
}

type ViewProps = { data: RosterData; canAssign: boolean; onAssign: (row: RosterRow) => void; onDay: (row: RosterRow, day: RosterDay) => void };

function DayCell({ row, day, canAssign, onDay, today }: { row: RosterRow; day: RosterDay; canAssign: boolean; onDay: ViewProps["onDay"]; today: string }) {
  const { label, detail } = dayText(day);
  const holiday = day.holiday ? (day.holiday.kind === "optional_picked" ? `Optional holiday: ${day.holiday.name}` : `Holiday: ${day.holiday.name}`) : null;
  const description = `${row.employee.name}, ${dayLabel(day.date)}: ${detail}${holiday ? `. ${holiday}` : ""}`;
  const content = (
    <span className="flex max-w-24 flex-col items-center gap-0.5">
      <span className={`line-clamp-2 break-words text-xs leading-tight ${day.source === "override" ? "font-semibold underline decoration-dotted" : day.status === "missing" ? "text-muted-foreground" : ""}`}>{label}</span>
      {holiday && <span className="text-[10px] leading-none text-amber-700 dark:text-amber-400">Holiday</span>}
    </span>
  );
  const highlight = day.date === today ? "bg-muted/60" : "";
  if (!canAssign || !row.canAssign) {
    return (
      <TableCell className={`text-center text-sm ${highlight}`} title={description}>
        <span className="sr-only">{description}</span>
        <span aria-hidden>{content}</span>
      </TableCell>
    );
  }
  return (
    <TableCell className={`p-1 text-center text-sm ${highlight}`}>
      <button type="button" className="w-full rounded px-1 py-1 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring" title={description} aria-label={`${description}. Change this day`} onClick={() => onDay(row, day)}>
        {content}
      </button>
    </TableCell>
  );
}

function DesktopRoster({ data, canAssign, onAssign, onDay }: ViewProps) {
  const days = data.rows[0]?.days.map((day) => day.date) ?? [];
  return (
    <Card className="hidden p-0 md:block">
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="sticky left-0 z-10 min-w-48 bg-card">Employee</TableHead>
              {days.map((date) => (
                <TableHead key={date} className={`min-w-14 text-center ${date === data.today ? "bg-muted/60" : ""}`}>
                  {data.view === "week" ? dayLabel(date) : dayLabel(date, { day: "numeric" })}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((row) => (
              <TableRow key={row.employee.id}>
                <TableCell className="sticky left-0 z-10 bg-card">
                  <div className="font-medium">{row.employee.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {row.employee.code}
                    {row.employee.branchName ? ` · ${row.employee.branchName}` : ""}
                  </div>
                  {canAssign && row.canAssign && (
                    <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => onAssign(row)}>
                      Assign shift
                    </Button>
                  )}
                </TableCell>
                {row.days.map((day) => (
                  <DayCell key={day.date} row={row} day={day} canAssign={canAssign} onDay={onDay} today={data.today} />
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}

function MobileRoster({ data, canAssign, onAssign, onDay }: ViewProps) {
  return (
    <ul className="grid gap-3 md:hidden">
      {data.rows.map((row) => (
        <li key={row.employee.id}>
          <Card className="gap-2 p-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">{row.employee.name}</div>
                <div className="text-xs text-muted-foreground">
                  {row.employee.code}
                  {row.employee.branchName ? ` · ${row.employee.branchName}` : ""}
                </div>
              </div>
              {canAssign && row.canAssign && (
                <Button variant="outline" size="sm" onClick={() => onAssign(row)}>
                  Assign
                </Button>
              )}
            </div>
            <ul className="divide-y text-sm">
              {row.days.map((day) => {
                const { label, detail } = dayText(day);
                const body = (
                  <>
                    <span className={day.date === data.today ? "font-semibold" : ""}>{dayLabel(day.date)}</span>
                    <span className="flex items-center gap-2 text-right">
                      {day.holiday && <Badge variant="outline">Holiday</Badge>}
                      <span className={day.source === "override" ? "font-semibold" : ""}>{label}</span>
                      <span className="sr-only">{detail}</span>
                    </span>
                  </>
                );
                return (
                  <li key={day.date}>
                    {canAssign && row.canAssign ? (
                      <button type="button" className="flex min-h-11 w-full items-center justify-between gap-2 py-1 text-left" aria-label={`${dayLabel(day.date)}: ${detail}. Change this day`} onClick={() => onDay(row, day)}>
                        {body}
                      </button>
                    ) : (
                      <div className="flex min-h-11 items-center justify-between gap-2 py-1">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        </li>
      ))}
    </ul>
  );
}
