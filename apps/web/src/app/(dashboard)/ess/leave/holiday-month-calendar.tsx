"use client";

import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import type { MyHolidayDay } from "@hrms/shared";
import { LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatHolidayDate } from "@/lib/holiday-format";

// Reusable monthly holiday grid (spec 48 follow-up). Presentation only: it receives the holidays that already apply to
// the employee (from `/api/holidays/me`) and never decides applicability itself. Weeks start on Monday; weekends are
// not special here (weekly offs belong to spec 50).

export type CalendarMonth = { year: number; month: number }; // month: 1–12

export const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const pad = (n: number): string => String(n).padStart(2, "0");

export const monthOfIso = (iso: string): CalendarMonth => ({ year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) });

/** Moves across year boundaries: December + 1 = January of the next year. */
export const shiftMonth = (view: CalendarMonth, delta: number): CalendarMonth => {
  const index = view.year * 12 + (view.month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
};

/** Days in the month, leap years included: day 0 of the next month is the last day of this one. */
export const daysInMonth = (view: CalendarMonth): number => new Date(Date.UTC(view.year, view.month, 0)).getUTCDate();

/** The `YYYY-MM-DD` prefix every date of the month shares. */
export const monthPrefix = (view: CalendarMonth): string => `${view.year}-${pad(view.month)}-`;

/** Cells for the grid, Monday first: null for the blank cells before the 1st and after the last day. */
export const buildMonthCells = (view: CalendarMonth): (string | null)[] => {
  const weekdayOfFirst = new Date(Date.UTC(view.year, view.month - 1, 1)).getUTCDay(); // Sunday = 0
  const leading = (weekdayOfFirst + 6) % 7;
  const days = Array.from({ length: daysInMonth(view) }, (_, index) => `${monthPrefix(view)}${pad(index + 1)}`);
  const cells: (string | null)[] = [...Array<null>(leading).fill(null), ...days];
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
};

export type HolidayTone = "mandatory" | "selected" | "available" | "unavailable";

/** Mandatory, a selected optional holiday, an optional holiday still available to pick, or an optional one that is not. */
export const toneOf = (day: MyHolidayDay): HolidayTone =>
  day.kind === "mandatory" ? "mandatory" : day.pickId ? "selected" : day.canPick ? "available" : "unavailable";

export const TONE_LABEL: Record<HolidayTone, string> = {
  mandatory: "Mandatory holiday",
  selected: "Selected optional holiday",
  available: "Optional holiday, available to pick",
  unavailable: "Optional holiday, not available",
};

const TONE_CELL: Record<HolidayTone, string> = {
  mandatory: "bg-success-soft",
  selected: "bg-info-soft",
  available: "bg-warning-soft",
  unavailable: "bg-muted/60",
};

/** A shape as well as a colour, so the meaning survives without colour. */
export function HolidayMarker({ tone, className }: { tone: HolidayTone; className?: string }) {
  if (tone === "selected") return <Check aria-hidden className={cn("size-3 shrink-0 text-info", className)} strokeWidth={3} />;
  const shape = {
    mandatory: "size-2 rounded-full bg-success",
    available: "size-2 rounded-full border-2 border-warning",
    unavailable: "size-2 rounded-full border border-dashed border-muted-foreground",
  }[tone];
  return <span aria-hidden className={cn(shape, "shrink-0", className)} />;
}

export function HolidayLegend() {
  const items: HolidayTone[] = ["mandatory", "available", "selected", "unavailable"];
  const labels: Record<HolidayTone, string> = {
    mandatory: "Mandatory holiday",
    available: "Optional, available to pick",
    selected: "Your selected optional holiday",
    unavailable: "Optional, not available",
  };
  return (
    <ul aria-label="Holiday legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((tone) => (
        <li key={tone} className="flex items-center gap-1.5">
          <HolidayMarker tone={tone} />
          {labels[tone]}
        </li>
      ))}
    </ul>
  );
}

type Props = {
  view: CalendarMonth;
  /** The employee's "today" on the company's clock; null until the first answer. */
  today: string | null;
  years: number[];
  /** Holidays of the requested year that apply to the employee; ignored while `loading`. */
  holidays: MyHolidayDay[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selectedDate: string | null;
  onNavigate: (view: CalendarMonth) => void;
  onToday: () => void;
  onSelectDate: (date: string) => void;
};

export function HolidayMonthCalendar({ view, today, years, holidays, loading, error, onRetry, selectedDate, onNavigate, onToday, onSelectDate }: Props) {
  const byDate = new Map(holidays.map((h) => [h.date, h]));
  const yearChoices = years.includes(view.year) ? years : [...years, view.year].sort((a, b) => a - b);

  return (
    <section aria-label="Holiday calendar" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon-sm" aria-label="Previous month" onClick={() => onNavigate(shiftMonth(view, -1))}>
          <ChevronLeft aria-hidden />
        </Button>
        <Select value={String(view.month)} onValueChange={(next) => next && onNavigate({ ...view, month: Number(next) })}>
          <SelectTrigger aria-label="Month" className="w-36">
            <SelectValue>{(value: string) => MONTH_LABELS[Number(value) - 1]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {MONTH_LABELS.map((label, index) => (
              <SelectItem key={label} value={String(index + 1)}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={String(view.year)} onValueChange={(next) => next && onNavigate({ ...view, year: Number(next) })}>
          <SelectTrigger aria-label="Year" className="w-28">
            <SelectValue>{(value: string) => value}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {yearChoices.map((year) => (
              <SelectItem key={year} value={String(year)}>
                {year}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" size="icon-sm" aria-label="Next month" onClick={() => onNavigate(shiftMonth(view, 1))}>
          <ChevronRight aria-hidden />
        </Button>
        <Button variant="ghost" size="sm" onClick={onToday} disabled={!today}>
          Today
        </Button>
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-4 text-sm">
          <span>{error}</span>
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : loading ? (
        <LoadingState variant="cards" count={1} />
      ) : (
        <>
          <div className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border bg-border">
            {WEEKDAY_LABELS.map((label) => (
              <div key={label} className="bg-muted/50 py-1.5 text-center text-xs font-medium text-muted-foreground">
                {label}
              </div>
            ))}
            {buildMonthCells(view).map((date, index) => {
              if (date === null) return <div key={`blank-${index}`} aria-hidden className="min-h-10 bg-background sm:min-h-[52px]" />;
              const day = byDate.get(date);
              const tone = day ? toneOf(day) : null;
              const isToday = date === today;
              const isSelected = date === selectedDate;
              const label = [
                formatHolidayDate(date),
                day ? `${day.name}, ${TONE_LABEL[tone!]}` : "No holiday",
                isToday ? "today" : null,
              ]
                .filter(Boolean)
                .join(", ");
              return (
                <button
                  key={date}
                  type="button"
                  aria-label={label}
                  aria-pressed={isSelected}
                  aria-current={isToday ? "date" : undefined}
                  title={day?.name}
                  onClick={() => onSelectDate(date)}
                  className={cn(
                    "flex min-h-10 min-w-0 flex-col items-stretch gap-0.5 p-1 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring sm:min-h-[52px] sm:p-1",
                    tone ? TONE_CELL[tone] : "bg-background",
                    isSelected && "ring-2 ring-inset ring-foreground/60",
                    isToday && "ring-2 ring-inset ring-primary",
                  )}
                >
                  <span className="flex items-center justify-between gap-1">
                    <span className={cn("text-xs font-medium tabular-nums", isToday && "text-primary")}>{Number(date.slice(8))}</span>
                    {tone && <HolidayMarker tone={tone} />}
                  </span>
                  {day && <span className="hidden truncate text-[11px] leading-tight text-foreground sm:block">{day.name}</span>}
                </button>
              );
            })}
          </div>
          <HolidayLegend />
        </>
      )}
    </section>
  );
}
