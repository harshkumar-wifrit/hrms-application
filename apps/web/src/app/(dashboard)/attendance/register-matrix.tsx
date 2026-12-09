"use client";

import { EmployeeCell, StatusBadge } from "@/components/attendance/attendance-ui";
import { statusLabel, statusShortLabel, statusTone, type Tone } from "@/lib/attendance-ui";
import { cn } from "cn";

export type RegisterDay = { id: string; employeeId: string; employeeName: string; employeeCode: string; department: string | null; branch: string | null;
  date: string; status: string; firstInAt: string | null; lastOutAt: string | null; netMinutes: number | null; flags: string[];
  corrected: boolean; explanation: { primary?: string } | null };

const dayHeader = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short" });
const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" });

const LEGEND: { tone: Tone; label: string }[] = [
  { tone: "success", label: "Present" }, { tone: "warning", label: "Late / half day" }, { tone: "danger", label: "Absent / missing punch" },
  { tone: "info", label: "Leave / holiday / corrected" }, { tone: "neutral", label: "Weekly off" },
];

/** The monthly grid: one row per employee, one column per date in the selected range. */
export function AttendanceMatrix({ days, onOpen }: { days: RegisterDay[]; onOpen: (day: RegisterDay) => void }) {
  const dates = [...new Set(days.map((day) => day.date))].sort();
  const employees = new Map<string, { name: string; code: string; days: Map<string, RegisterDay> }>();
  for (const day of days) {
    const row = employees.get(day.employeeId) ?? { name: day.employeeName, code: day.employeeCode, days: new Map<string, RegisterDay>() };
    row.days.set(day.date, day);
    employees.set(day.employeeId, row);
  }
  return <div className="space-y-2">
    <div className="max-h-[65vh] overflow-auto rounded-xl border bg-card">
      <table className="w-max min-w-full border-separate border-spacing-0 text-left text-sm">
        <caption className="sr-only">Employee attendance by date</caption>
        <thead>
          <tr>
            <th scope="col" className="sticky left-0 top-0 z-30 min-w-52 border-b border-r bg-muted px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Employee</th>
            {dates.map((date) => <th scope="col" key={date} className="sticky top-0 z-20 min-w-20 border-b bg-muted px-2 py-2 text-center text-xs font-medium text-muted-foreground">
              <span className="block text-foreground">{dayHeader.format(new Date(`${date}T00:00:00Z`))}</span>
              <span className="block font-normal">{weekday.format(new Date(`${date}T00:00:00Z`))}</span>
            </th>)}
          </tr>
        </thead>
        <tbody>
          {[...employees].map(([id, employee]) => <tr key={id} className="group">
            <th scope="row" className="sticky left-0 z-10 border-b border-r bg-card px-3 py-2 text-left font-normal group-hover:bg-muted/40">
              <EmployeeCell name={employee.name} code={employee.code} />
            </th>
            {dates.map((date) => {
              const day = employee.days.get(date);
              return <td key={date} className="border-b p-1 text-center align-middle">
                {day ? <button type="button" onClick={() => onOpen(day)} aria-label={`${employee.name}, ${dayHeader.format(new Date(`${date}T00:00:00Z`))}: ${statusLabel(day.status)}${day.flags.length ? `, ${day.flags.length} flags` : ""}. Open details`}
                  className="flex w-full flex-col items-center gap-0.5 rounded-md p-1 transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                  <StatusBadge tone={statusTone(day.status)}>{statusShortLabel(day.status)}</StatusBadge>
                  {day.flags.length > 0 && <span className="text-[11px] text-foreground tabular-nums">{day.flags.length} {day.flags.length === 1 ? "flag" : "flags"}</span>}
                </button>
                  : <span className={cn("inline-block rounded-md border border-dashed px-2 py-1 text-[11px] text-muted-foreground")} title="No processed attendance for this day. This is not an absence.">Not processed</span>}
              </td>;
            })}
          </tr>)}
        </tbody>
      </table>
    </div>
    <AttendanceLegend />
  </div>;
}

const DOT: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-destructive", info: "bg-info", neutral: "bg-muted-foreground" };

export function AttendanceLegend() {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground" aria-label="Status legend">
    {LEGEND.map((item) => <span key={item.label} className="inline-flex items-center gap-1.5"><span className={cn("size-2 rounded-full", DOT[item.tone])} aria-hidden="true" />{item.label}</span>)}
    <span className="inline-flex items-center gap-1.5"><span className="rounded-md border border-dashed px-1.5 py-0.5 text-[11px]">Not processed</span>No processed record yet. Not an absence.</span>
    <span>Small number under a status = review flags.</span>
  </div>;
}
