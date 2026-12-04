"use client";

import { useState } from "react";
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

export function MyLeavePage() {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 pb-10">
      <header>
        <h1 className="text-2xl font-semibold">Leave</h1>
        <p className="text-sm text-muted-foreground">Your holiday calendar and optional holidays.</p>
      </header>
      <Tabs defaultValue="holidays">
        <div className="overflow-x-auto">
          <TabsList variant="line">
            <TabsTrigger value="holidays">Holidays</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="holidays" className="pt-2">
          <MyHolidays />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function MyHolidays() {
  const upcoming = useApiResource<{ items: UpcomingHoliday[] }>("/api/holidays/me/upcoming?limit=5");
  const [year, setYear] = useState<number | null>(null);
  // The first answer tells us "today" on the company's clock; until then show this year by the browser's.
  const fallbackYear = new Date().getFullYear();
  const shownYear = year ?? fallbackYear;
  const calendar = useApiResource<MyHolidayCalendar>(`/api/holidays/me?year=${shownYear}`);
  const [pending, setPending] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<MyHolidayDay | null>(null);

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
  const today = calendar.data?.today ?? null;
  const years = holidayYearOptions(today ?? `${fallbackYear}-01-01`);

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle>Upcoming holidays</CardTitle>
        </CardHeader>
        <CardContent>
          {upcoming.failure && <ErrorState message={upcoming.failure.kind === "error" ? upcoming.failure.message : "Not available"} onRetry={upcoming.reload} />}
          {!upcoming.data && !upcoming.failure && <LoadingState count={2} />}
          {upcoming.data && upcoming.data.items.length === 0 && <p className="text-sm text-muted-foreground">No holidays in the next twelve months.</p>}
          {upcoming.data && upcoming.data.items.length > 0 && (
            <ul className="divide-y">
              {upcoming.data.items.map((item) => (
                <li key={item.date} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="font-medium">{item.name}</span>
                  <span className="text-muted-foreground">
                    {holidayWeekday(item.date)}, {formatHolidayDate(item.date)}
                    {item.kind === "optional_picked" && " · your optional holiday"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="my-holiday-year" className="text-sm font-medium">
          Year
        </label>
        <select id="my-holiday-year" className="h-9 rounded-md border bg-background px-3 text-sm" value={shownYear} onChange={(e) => setYear(Number(e.target.value))}>
          {(years.includes(shownYear) ? years : [...years, shownYear].sort()).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>

      {calendar.failure?.kind === "error" && <ErrorState message={calendar.failure.message} onRetry={calendar.reload} />}
      {(!calendar.data || calendar.data.year !== shownYear) && !calendar.failure && <LoadingState variant="cards" count={3} />}
      {calendar.data && calendar.data.year === shownYear && (
        <YearView data={calendar.data} pending={pending} onPick={(day) => void pick(day)} onCancel={setCancelling} />
      )}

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

function YearView({ data, pending, onPick, onCancel }: { data: MyHolidayCalendar; pending: string | null; onPick: (day: MyHolidayDay) => void; onCancel: (day: MyHolidayDay) => void }) {
  const { entitlement } = data;
  const configured = data.segments.filter((s) => s.calendarId !== null);
  const used = entitlement.consumed + entitlement.reserved;
  const hasOptional = data.holidays.some((h) => h.kind === "optional");

  return (
    <>
      <section aria-label="Optional holiday entitlement" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Allowance" value={entitlement.eligible ? entitlement.allowance : 0} />
        <Stat label="Taken" value={entitlement.consumed} />
        <Stat label="Booked ahead" value={entitlement.reserved} />
        <Stat label="Left" value={entitlement.remaining} />
      </section>
      <div className="space-y-1 text-sm text-muted-foreground">
        {!entitlement.eligible && hasOptional && <p>You are not eligible to pick optional holidays{used > 0 ? "; holidays you already picked stay yours" : ""}.</p>}
        {entitlement.dateSpecific && (
          <p>
            Your calendar or placement changes later in {data.year}. The figures are as of {formatHolidayDate(entitlement.asOf)}; each pick is checked
            against the calendar, allowance and eligibility that apply on its own date.
          </p>
        )}
        {configured.length > 0 && (
          <p>
            Calendar{configured.length > 1 ? "s" : ""}:{" "}
            {configured.map((s) => `${s.calendarName ?? "Holiday calendar"}${s.source === "default" ? " (company default)" : ""} — ${formatHolidayRange(s.from, s.to)}`).join("; ")}
          </p>
        )}
      </div>

      {configured.length === 0 ? (
        <EmptyState icon={CalendarDays} title={`No holiday calendar for ${data.year} yet`} description="Your company has not published one that applies to you. Check back later." />
      ) : data.holidays.length === 0 ? (
        <EmptyState icon={CalendarDays} title="No holidays listed" description={`Your calendar for ${data.year} has no holidays yet.`} />
      ) : (
        <Card className="p-0">
          <ul className="divide-y" aria-label={`Holidays in ${data.year}`}>
            {data.holidays.map((day) => (
              <li key={day.holidayId} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    {day.name}
                    <Badge variant={day.kind === "mandatory" ? "secondary" : "outline"}>{day.kind === "mandatory" ? "Holiday" : day.pickId ? "Optional · picked" : "Optional"}</Badge>
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {holidayWeekday(day.date)}, {formatHolidayDate(day.date)}
                    {day.note ? ` · ${day.note}` : ""}
                  </p>
                  {day.kind === "optional" && day.unavailableReason && !day.canPick && !day.canCancel && (
                    <p className="text-xs text-muted-foreground">{day.unavailableReason}</p>
                  )}
                </div>
                {day.kind === "optional" && (day.canPick || day.canCancel) && (
                  <div className="shrink-0">
                    {day.canPick && (
                      <Button size="sm" onClick={() => onPick(day)} disabled={pending !== null} aria-label={`Pick ${day.name} on ${formatHolidayDate(day.date)}`}>
                        {pending === day.holidayId ? "Picking…" : "Pick"}
                      </Button>
                    )}
                    {day.canCancel && (
                      <Button size="sm" variant="outline" onClick={() => onCancel(day)} disabled={pending !== null} aria-label={`Cancel ${day.name} on ${formatHolidayDate(day.date)}`}>
                        Cancel pick
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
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
