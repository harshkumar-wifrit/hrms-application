// Display helpers for holiday calendars (spec 48). A holiday is a calendar DAY (`YYYY-MM-DD`), not an instant: it is
// formatted in UTC so neither the browser's nor the server's time zone can move it to another day.

const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const WEEKDAY = new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "UTC" });

const asUtc = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

/** `26 Jan 2027` */
export function formatHolidayDate(isoDate: string): string {
  return DAY.format(asUtc(isoDate));
}

/** `Tue` */
export function holidayWeekday(isoDate: string): string {
  return WEEKDAY.format(asUtc(isoDate));
}

/** `26 Jan 2027 – 14 Aug 2027`, or one day when both ends are the same. */
export function formatHolidayRange(from: string, to: string): string {
  return from === to ? formatHolidayDate(from) : `${formatHolidayDate(from)} – ${formatHolidayDate(to)}`;
}

/** The years the screens offer: last year, this year and the next two. */
export function holidayYearOptions(today: string): number[] {
  const year = Number(today.slice(0, 4));
  return [year - 1, year, year + 1, year + 2];
}
