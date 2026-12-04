// The employee's own holiday calendar on ESS (spec 48): the year's holidays as they apply to them DATE BY DATE (a
// transfer switches calendars on its date, so Bengaluru's holidays before it and Pune's from it), their optional picks
// and entitlement, and what they may pick or cancel. Everything is read through `holidaysBetween` and the pick rules in
// `optional-picks.ts`, so this screen and attendance can never disagree. The employee is always the session's own:
// no route takes an employee id.
import { EmployeeStatus, type MyCalendarSegment, type MyHolidayCalendar, type MyHolidayDay, type UpcomingHoliday } from "@hrms/shared";
import type { Access } from "../../lib/access/rbac.js";
import { addDaysToIso, dateOfIso, isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { tenantToday } from "../core-hr/employment-history-store.js";
import { yearEnd, yearStart } from "./holiday-dates.js";
import { eligibilityResolver, holidaysBetween, loadPlacement, placementOn } from "./holiday-resolution.js";
import { getOptionalEntitlement, listOptionalPicks, type EmployeeSelfContext } from "./optional-picks.js";

/** The session's own employee; a login with no employee record has no holiday calendar. */
export const selfContext = (tenant: { tenantId: string; userId: string; access: Access }): EmployeeSelfContext => {
  const employeeId = tenant.access.employeeId;
  if (!employeeId) throw new AppError(403, "FORBIDDEN", "Only an employee has a holiday calendar");
  return { tenantId: tenant.tenantId, actorUserId: tenant.userId, employeeId };
};

export const getMyCalendar = async (ctx: EmployeeSelfContext, year: number): Promise<MyHolidayCalendar> => {
  const from = yearStart(year);
  const to = yearEnd(year);
  const [answers, entitlement, picks, today, placement] = await Promise.all([
    holidaysBetween(ctx.employeeId, from, to),
    getOptionalEntitlement(ctx.employeeId, year),
    listOptionalPicks(ctx.employeeId, year),
    tenantToday(tenantPrisma, ctx.tenantId),
    loadPlacement(tenantPrisma, ctx.employeeId),
  ]);

  // Which calendar applied when: runs of days with the same calendar.
  const segments: MyCalendarSegment[] = [];
  for (const answer of answers) {
    const last = segments.at(-1);
    if (last && last.calendarId === answer.calendarId && last.source === answer.calendarSource) last.to = answer.date;
    else segments.push({ calendarId: answer.calendarId, calendarName: null, source: answer.calendarSource, from: answer.date, to: answer.date });
  }
  const calendarIds = [...new Set(segments.flatMap((s) => (s.calendarId ? [s.calendarId] : [])))];
  const [calendars, holidays] = calendarIds.length
    ? await Promise.all([
        tenantPrisma.holidayCalendar.findMany({ where: { id: { in: calendarIds } }, select: { id: true, name: true, optionalAllowance: true } }),
        tenantPrisma.holiday.findMany({
          where: { calendarId: { in: calendarIds }, date: { gte: dateOfIso(from), lte: dateOfIso(to) } },
          select: { id: true, calendarId: true, date: true, name: true, kind: true, note: true },
          orderBy: { date: "asc" },
        }),
      ])
    : [[], []];
  const calendarById = new Map(calendars.map((c) => [c.id, c]));
  for (const segment of segments) segment.calendarName = segment.calendarId ? (calendarById.get(segment.calendarId)?.name ?? null) : null;

  const calendarOnDay = new Map(answers.map((a) => [a.date, a.calendarId]));
  const activePicks = picks.filter((p) => p.status === "active");
  const pickByHoliday = new Map(activePicks.map((p) => [p.holidayId, p]));
  const pickedDates = new Set(activePicks.map((p) => p.date));
  const used = activePicks.length;
  const eligibleOn = eligibilityResolver(tenantPrisma, ctx.tenantId);

  const days: MyHolidayDay[] = [];
  for (const holiday of holidays) {
    const date = isoDateOf(holiday.date);
    // Only the holidays of the calendar that applies to the employee ON THAT DAY.
    if (calendarOnDay.get(date) !== holiday.calendarId) continue;
    const pick = pickByHoliday.get(holiday.id) ?? null;
    let canPick = false;
    let canCancel = false;
    let unavailableReason: string | null = null;
    if (holiday.kind === "optional") {
      if (pick) {
        canCancel = date > today;
        if (!canCancel) unavailableReason = "Taken: a pick can be cancelled only before its date";
      } else if (date <= today) {
        unavailableReason = "Optional holidays can be picked only before their date";
      } else if (pickedDates.has(date)) {
        unavailableReason = "You already picked an optional holiday on this date";
      } else {
        const on = placementOn(placement, date);
        const allowance = calendarById.get(holiday.calendarId)?.optionalAllowance ?? 0;
        if (on.status !== EmployeeStatus.Active) unavailableReason = "You are not employed on this date";
        else if (!(await eligibleOn(on, date))) unavailableReason = "You are not eligible for optional holidays on this date";
        else if (allowance === 0) unavailableReason = "Your calendar allows no optional holidays";
        else if (used >= allowance) unavailableReason = `You have used your ${allowance} optional holiday${allowance === 1 ? "" : "s"} for ${year}`;
        else canPick = true;
      }
    }
    days.push({
      holidayId: holiday.id,
      calendarId: holiday.calendarId,
      date,
      name: holiday.name,
      kind: holiday.kind,
      note: holiday.note,
      pickId: pick?.id ?? null,
      canPick,
      canCancel,
      unavailableReason,
    });
  }
  return { year, today, segments, holidays: days, entitlement, picks };
};

/** The employee's next holidays (mandatory, and optional ones they picked) from today, across the year end. */
export const getMyUpcoming = async (ctx: EmployeeSelfContext, limit: number): Promise<UpcomingHoliday[]> => {
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const answers = await holidaysBetween(ctx.employeeId, today, addDaysToIso(today, 365));
  return answers
    .filter((a) => a.kind !== "none")
    .slice(0, limit)
    .map((a) => ({ date: a.date, name: a.name ?? "", kind: a.kind as UpcomingHoliday["kind"] }));
};
