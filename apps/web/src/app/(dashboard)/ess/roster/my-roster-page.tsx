"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { MyRoster, MyRosterArrangement, MyRosterDay, MyRosterUpcoming } from "@hrms/shared";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { formatHolidayDate } from "@/lib/holiday-format";
import { cn } from "@/lib/utils";
import {
  dayBadges,
  formatBreak,
  formatDayMonth,
  formatMonthYear,
  formatTiming,
  formatWeekday,
  formatWorkingHours,
  kindLabel,
  rosterPath,
  stepAnchor,
  type DayBadge,
  type RosterView,
} from "./my-roster-format";

// Spec 49: the employee's own shift and roster. Read only, for every role: nothing here changes a schedule.
export function MyRosterPage() {
  const [view, setView] = useState<RosterView>("week");
  const [anchor, setAnchor] = useState<string | null>(null);
  const resource = useApiResource<MyRoster>(rosterPath(view, anchor));
  const data = resource.data;

  if (resource.failure?.kind === "forbidden") return <ForbiddenState />;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 pb-10">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">My Shift &amp; Roster</h1>
        <p className="text-sm text-muted-foreground">Your working shift and schedule.</p>
      </header>

      {!data ? (
        resource.failure ? (
          <ErrorState message={resource.failure.kind === "error" ? resource.failure.message : undefined} onRetry={resource.reload} />
        ) : (
          <LoadingState variant="cards" count={2} />
        )
      ) : (
        <>
          <CurrentShiftCard current={data.current} upcoming={data.upcoming} />
          <ScheduleCard
            data={data}
            view={view}
            onView={(next) => setView(next)}
            onStep={(direction) => setAnchor(stepAnchor(view, data.from, data.to, direction))}
            onToday={() => setAnchor(null)}
          />
        </>
      )}
    </div>
  );
}

function CurrentShiftCard({ current, upcoming }: { current: MyRosterArrangement | null; upcoming: MyRosterUpcoming | null }) {
  if (!current) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Current shift</CardTitle>
        </CardHeader>
        <CardContent>
          <EmptyState title="No shift assigned yet" description="HR has not set a shift for you. Your shift will appear here once it is set." />
        </CardContent>
      </Card>
    );
  }

  const timing = formatTiming(current.timing) ?? (current.kind === "rotation" ? "Varies with the rotation" : "—");
  const flexible = current.kind === "flexible";
  const rotationNote = current.rotation
    ? `${current.rotation.cycleDays}-day cycle · today: ${
        current.rotation.todayStatus === "scheduled" ? "working" : current.rotation.todayStatus === "off" ? "day off" : "not scheduled"
      }`
    : null;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <CardTitle>Current shift</CardTitle>
          <p className="text-xs text-muted-foreground">
            {kindLabel(current.kind)}
            {current.source === "default" ? " · default schedule" : ""}
          </p>
        </div>
        <Badge className="bg-primary/10 text-primary">Active</Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-0.5">
          <p className="text-lg font-semibold">{current.name}</p>
          {rotationNote ? <p className="text-sm text-muted-foreground">{rotationNote}</p> : null}
        </div>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Field label={flexible ? "Window" : "Shift timing"} value={timing} />
          <Field label={flexible ? "Hours to work" : "Working hours"} value={formatWorkingHours(current.workingMinutes)} />
          <Field label="Break" value={formatBreak(current.breakMinutes)} />
          <Field label="Effective from" value={formatHolidayDate(current.effectiveFrom)} />
          <Field label="Effective to" value={current.effectiveTo ? formatHolidayDate(current.effectiveTo) : "No end date"} />
        </dl>
        {upcoming ? (
          <div className="flex flex-col gap-0.5 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
            <p className="font-medium">Upcoming change from {formatHolidayDate(upcoming.effectiveFrom)}</p>
            <p className="text-muted-foreground">
              {upcoming.name}
              {formatTiming(upcoming.timing) ? ` · ${formatTiming(upcoming.timing)}` : ""}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

function ScheduleCard({
  data,
  view,
  onView,
  onStep,
  onToday,
}: {
  data: MyRoster;
  view: RosterView;
  onView: (view: RosterView) => void;
  onStep: (direction: -1 | 1) => void;
  onToday: () => void;
}) {
  const range = view === "month" ? formatMonthYear(data.from) : `${formatHolidayDate(data.from)} – ${formatHolidayDate(data.to)}`;
  const period = view === "month" ? "month" : "week";

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3">
        <div className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>My schedule</CardTitle>
          <Tabs value={view} onValueChange={(value) => onView(value as RosterView)}>
            <TabsList>
              <TabsTrigger value="week">Week</TabsTrigger>
              <TabsTrigger value="month">Month</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <div className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" aria-label={`Previous ${period}`} onClick={() => onStep(-1)}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button variant="outline" size="icon" aria-label={`Next ${period}`} onClick={() => onStep(1)}>
              <ChevronRight aria-hidden="true" />
            </Button>
            <Button variant="outline" onClick={onToday}>
              Today
            </Button>
          </div>
          <p className="text-sm font-medium text-muted-foreground" aria-live="polite">
            {range}
          </p>
        </div>
      </CardHeader>
      <CardContent>
        <DayTable days={data.days} today={data.today} />
        <ul className="flex flex-col divide-y md:hidden">
          {data.days.map((day) => (
            <DayItem key={day.date} day={day} isToday={day.date === data.today} />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function DayTable({ days, today }: { days: MyRosterDay[]; today: string }) {
  return (
    <div className="hidden overflow-hidden rounded-lg border md:block">
      <table className="w-full text-sm">
        <caption className="sr-only">Your shifts for the period shown</caption>
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Date</th>
            <th scope="col" className="px-3 py-2 font-medium">Day</th>
            <th scope="col" className="px-3 py-2 font-medium">Shift</th>
            <th scope="col" className="px-3 py-2 font-medium">Shift timing</th>
          </tr>
        </thead>
        <tbody>
          {days.map((day) => {
            const isToday = day.date === today;
            return (
              <tr key={day.date} className={cn("border-t transition-colors hover:bg-muted/40", isToday && "bg-primary/5")}>
                <td className="whitespace-nowrap px-3 py-2">
                  <span className="flex items-center gap-2">
                    {formatDayMonth(day.date)}
                    {isToday ? <Badge className="bg-primary text-primary-foreground">Today</Badge> : null}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{formatWeekday(day.date)}</td>
                <td className="px-3 py-2">
                  <ShiftCell day={day} />
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{formatTiming(day.timing) ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DayItem({ day, isToday }: { day: MyRosterDay; isToday: boolean }) {
  return (
    <li className={cn("flex flex-col gap-1.5 py-3", isToday && "-mx-3 bg-primary/5 px-3")}>
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="font-medium">
          {formatWeekday(day.date)}, {formatDayMonth(day.date)}
        </span>
        {isToday ? <Badge className="bg-primary text-primary-foreground">Today</Badge> : null}
      </div>
      <ShiftCell day={day} />
      <p className="text-sm text-muted-foreground">{formatTiming(day.timing) ?? "No timing"}</p>
    </li>
  );
}

function ShiftCell({ day }: { day: MyRosterDay }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={cn("text-sm", !day.shift && "text-muted-foreground")}>{day.shift?.name ?? "—"}</span>
      {dayBadges(day).map((badge) => (
        <Badge key={badge.label} variant={badge.tone === "holiday" ? "outline" : "secondary"} className={toneClass(badge)}>
          {badge.label}
        </Badge>
      ))}
    </div>
  );
}

const TONE_CLASS: Record<DayBadge["tone"], string> = {
  scheduled: "bg-primary/10 text-primary",
  off: "bg-muted text-muted-foreground",
  holiday: "text-foreground",
  adjusted: "bg-secondary text-secondary-foreground",
  missing: "text-muted-foreground",
};

const toneClass = (badge: DayBadge): string => TONE_CLASS[badge.tone];
