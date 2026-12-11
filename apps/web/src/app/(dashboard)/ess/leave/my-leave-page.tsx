"use client";

import { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import { toast } from "sonner";
import type { MyHolidayCalendar, MyHolidayDay, UpcomingHoliday } from "@hrms/shared";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatHolidayDate, formatHolidayRange, holidayWeekday, holidayYearOptions } from "@/lib/holiday-format";
import { cn } from "@/lib/utils";
import { LeaveBalances } from "./leave-balances";
import {
  HolidayMonthCalendar,
  HolidayMarker,
  MONTH_LABELS,
  daysInMonth,
  monthOfIso,
  monthPrefix,
  toneOf,
  TONE_LABEL,
  type CalendarMonth,
} from "./holiday-month-calendar";

// Spec 48: the employee's own leave area. Holidays is its first tab; leave balances and applications (specs 58–60)
// join it as further tabs. Each tab owns its heading, so the Holidays view can read "Holiday Calendar".
// Needs no permission — only an employee record of one's own.
export function MyLeavePage() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-10">
      <Tabs defaultValue="balances">
        <div className="overflow-x-auto">
          <TabsList variant="line">
            <TabsTrigger value="balances">Balances</TabsTrigger>
            <TabsTrigger value="holidays">Holidays</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="balances" className="pt-2"><LeaveBalances /></TabsContent>
        <TabsContent value="holidays" className="pt-2">
          <MyHolidays />
        </TabsContent>
      </Tabs>
    </div>
  );
}

const pad = (n: number): string => String(n).padStart(2, "0");

/** The browser's calendar date, used only until the company's "today" arrives with the first answer. */
const browserToday = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

function MyHolidays() {
  const upcoming = useApiResource<{ items: UpcomingHoliday[] }>("/api/holidays/me/upcoming?limit=5");
  const [cursor, setCursor] = useState<CalendarMonth | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<MyHolidayDay | null>(null);

  const fallbackToday = browserToday();
  const requestedYear = cursor?.year ?? Number(fallbackToday.slice(0, 4));
  const calendar = useApiResource<MyHolidayCalendar>(`/api/holidays/me?year=${requestedYear}`);
  const today = calendar.data?.today ?? null;
  const view: CalendarMonth = cursor ?? monthOfIso(today ?? fallbackToday);

  // The company's clock can be a different year from the browser's near New Year: follow it once it is known.
  // Adjusted while rendering (not in an effect), and only while no month is chosen, so it runs at most once.
  if (cursor === null && today && Number(today.slice(0, 4)) !== requestedYear) setCursor(monthOfIso(today));

  // Scroll the selected date's row into the details list (mobile puts the list below the grid).
  useEffect(() => {
    if (selectedDate) document.getElementById(`holiday-${selectedDate}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedDate]);

  const reload = () => {
    calendar.reload();
    upcoming.reload();
  };

  const pick = async (day: MyHolidayDay) => {
    if (pending) return;
    setPending(day.holidayId);
    try {
      await apiClient("/api/holidays/me/picks", { method: "POST", body: { holidayId: day.holidayId } });
      toast.success(`${day.name} on ${formatHolidayDate(day.date)} is now your holiday`);
      reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not pick this holiday. Try again.");
      reload();
    } finally {
      setPending(null);
    }
  };

  if (calendar.failure?.kind === "forbidden") return <ForbiddenState />;

  // Only an answer for the requested year is ever shown; a failed refresh keeps no figures on screen.
  const ready = !calendar.failure && calendar.data !== null && calendar.data.year === requestedYear;
  const data = ready ? calendar.data : null;
  const monthHolidays = data ? data.holidays.filter((h) => h.date.startsWith(monthPrefix(view))) : [];
  const firstOfMonth = `${monthPrefix(view)}01`;
  const lastOfMonth = `${monthPrefix(view)}${pad(daysInMonth(view))}`;
  const calendarCovers = data ? data.segments.some((s) => s.calendarId !== null && s.from <= lastOfMonth && s.to >= firstOfMonth) : false;
  const years = holidayYearOptions(today ?? fallbackToday);

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold">Holiday Calendar</h2>
        <p className="text-sm text-muted-foreground">
          Your holidays under the calendar that applies to you, and the optional holidays you pick. Holidays are shown on the date they apply.
        </p>
      </header>

      {data && <EntitlementSummary data={data} />}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
      <div className="flex min-w-0 flex-col gap-5">
      <Card className="gap-4 p-4">
        <HolidayMonthCalendar
          view={view}
          today={today}
          years={years}
          holidays={data ? data.holidays : []}
          loading={!calendar.failure && !ready}
          error={calendar.failure?.kind === "error" ? calendar.failure.message : null}
          onRetry={calendar.reload}
          selectedDate={selectedDate}
          onNavigate={(next) => setCursor(next)}
          onToday={() => {
            const todayIso = today ?? fallbackToday;
            setCursor(monthOfIso(todayIso));
            setSelectedDate(todayIso);
          }}
          onSelectDate={(date) => setSelectedDate((current) => (current === date ? null : date))}
        />
      </Card>

      <Card className="gap-3 p-4">
        <CardHeader className="p-0">
          <CardTitle className="text-base">
            Holidays in {MONTH_LABELS[view.month - 1]} {view.year}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {calendar.failure?.kind === "error" ? (
            <p className="text-sm text-muted-foreground">Holidays could not be loaded.</p>
          ) : !data ? (
            <LoadingState count={2} />
          ) : !calendarCovers ? (
            <EmptyState
              icon={CalendarDays}
              title="No holiday calendar has been assigned for this period."
              description={`No calendar applies to you in ${MONTH_LABELS[view.month - 1]} ${view.year}. You can still browse other months.`}
            />
          ) : monthHolidays.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No holidays scheduled for this month.</p>
          ) : (
            <MonthHolidayList
              holidays={monthHolidays}
              selectedDate={selectedDate}
              pending={pending}
              onPick={(day) => void pick(day)}
              onCancel={setCancelling}
            />
          )}
          {data && data.segments.some((s) => s.calendarId !== null) && (
            <p className="mt-3 text-xs text-muted-foreground">
              Calendar{data.segments.filter((s) => s.calendarId !== null).length > 1 ? "s" : ""}:{" "}
              {data.segments
                .filter((s) => s.calendarId !== null)
                .map((s) => `${s.calendarName ?? "Holiday calendar"}${s.source === "default" ? " (company default)" : ""} — ${formatHolidayRange(s.from, s.to)}`)
                .join("; ")}
            </p>
          )}
        </CardContent>
      </Card>

      </div>

      <UpcomingSection state={upcoming} />
      </div>

      {cancelling && (
        <CancelPickDialog
          day={cancelling}
          onClose={() => setCancelling(null)}
          onDone={() => {
            setCancelling(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function EntitlementSummary({ data }: { data: MyHolidayCalendar }) {
  const { entitlement } = data;
  const used = entitlement.consumed + entitlement.reserved;
  const hasOptional = data.holidays.some((h) => h.kind === "optional");
  return (
    <section aria-label={`Optional holiday entitlement for ${data.year}`} className="flex flex-col gap-2">
      <p className="text-sm font-medium">Optional holidays in {data.year} (annual)</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Annual allowance" value={entitlement.eligible ? entitlement.allowance : 0} />
        <Stat label="Taken" value={entitlement.consumed} />
        <Stat label="Booked ahead" value={entitlement.reserved} />
        <Stat label="Remaining" value={entitlement.remaining} />
      </div>
      <div className="space-y-1 text-xs text-muted-foreground">
        {!entitlement.eligible && hasOptional && <p>You are not eligible to pick optional holidays{used > 0 ? "; holidays you already picked stay yours" : ""}.</p>}
        {entitlement.dateSpecific && (
          <p>
            Your calendar or placement changes later in {data.year}. The figures are as of {formatHolidayDate(entitlement.asOf)}; each pick is checked against
            the calendar, allowance and eligibility that apply on its own date.
          </p>
        )}
      </div>
    </section>
  );
}

function MonthHolidayList({
  holidays,
  selectedDate,
  pending,
  onPick,
  onCancel,
}: {
  holidays: MyHolidayDay[];
  selectedDate: string | null;
  pending: string | null;
  onPick: (day: MyHolidayDay) => void;
  onCancel: (day: MyHolidayDay) => void;
}) {
  return (
    <ul className="divide-y" aria-label="Holidays this month">
      {holidays.map((day) => {
        const tone = toneOf(day);
        const statusText = tone === "mandatory" ? "Mandatory" : tone === "selected" ? "Selected" : tone === "available" ? "Available to pick" : "Not available";
        return (
          <li
            key={day.holidayId}
            id={`holiday-${day.date}`}
            className={cn("flex flex-col gap-2 px-1 py-3 sm:flex-row sm:items-center sm:justify-between", selectedDate === day.date && "rounded-md bg-muted/60 px-2")}
          >
            <div className="flex min-w-0 gap-3">
              <div className="w-12 shrink-0 text-center">
                <p className="text-lg font-semibold tabular-nums">{Number(day.date.slice(8))}</p>
                <p className="text-xs text-muted-foreground">{holidayWeekday(day.date)}</p>
              </div>
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-medium break-words">
                  <HolidayMarker tone={tone} />
                  {day.name}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatHolidayDate(day.date)}
                  {day.note ? ` · ${day.note}` : ""}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Badge variant={day.kind === "mandatory" ? "secondary" : "outline"}>{day.kind === "mandatory" ? "Mandatory holiday" : "Optional holiday"}</Badge>
                  <span className="text-xs text-muted-foreground" title={TONE_LABEL[tone]}>
                    {statusText}
                  </span>
                </div>
                {day.kind === "optional" && day.unavailableReason && !day.canPick && !day.canCancel && (
                  <p className="mt-1 text-xs text-muted-foreground">{day.unavailableReason}</p>
                )}
              </div>
            </div>
            {day.kind === "optional" && (day.canPick || day.canCancel) && (
              <div className="shrink-0">
                {day.canPick && (
                  <Button size="sm" onClick={() => onPick(day)} disabled={pending !== null} aria-label={`Select ${day.name} on ${formatHolidayDate(day.date)}`}>
                    {pending === day.holidayId ? "Selecting…" : "Select"}
                  </Button>
                )}
                {day.canCancel && (
                  <Button size="sm" variant="outline" onClick={() => onCancel(day)} disabled={pending !== null} aria-label={`Cancel ${day.name} on ${formatHolidayDate(day.date)}`}>
                    Cancel selection
                  </Button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function UpcomingSection({ state }: { state: ReturnType<typeof useApiResource<{ items: UpcomingHoliday[] }>> }) {
  return (
    <section aria-label="Upcoming holidays" className="flex flex-col gap-2 rounded-xl border p-4">
      <h3 className="text-sm font-semibold">Upcoming holidays</h3>
      {state.failure && <ErrorState message={state.failure.kind === "error" ? state.failure.message : "Not available"} onRetry={state.reload} />}
      {!state.data && !state.failure && <LoadingState count={2} />}
      {state.data && state.data.items.length === 0 && <p className="text-sm text-muted-foreground">No holidays in the next twelve months.</p>}
      {state.data && state.data.items.length > 0 && (
        <ul className="divide-y text-sm">
          {state.data.items.map((item) => (
            <li key={`${item.date}-${item.name}`} className="flex items-center justify-between gap-3 py-1.5">
              <span className="min-w-0 truncate font-medium">{item.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {holidayWeekday(item.date)}, {formatHolidayDate(item.date)}
                {item.kind === "optional_picked" && " · your optional holiday"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border p-2.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function CancelPickDialog({ day, onClose, onDone }: { day: MyHolidayDay; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    if (busy || !day.pickId) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient(`/api/holidays/me/picks/${day.pickId}/cancel`, { method: "POST" });
      toast.success(`${day.name} cancelled; the pick is free again`);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not cancel. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel {day.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {formatHolidayDate(day.date)} becomes a working day for you again, and the pick returns to your allowance. A pick can be cancelled only before its
            date.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
          <Button variant="destructive" onClick={() => void go()} disabled={busy}>
            {busy ? "Cancelling…" : "Cancel pick"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
