import { EmployeeStatus } from "@hrms/shared";

/** First letters of the first and last word — "Arjun Mehta" → "AM", "Madonna" → "M". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0]!.charAt(0);
  const last = words.length > 1 ? words[words.length - 1]!.charAt(0) : "";
  return (first + last).toUpperCase();
}

/** A stored calendar date (UTC midnight), shown as-is — converting it to a timezone could show the day before. */
export function formatCalendarDate(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** A real instant (an audit row's timestamp), shown in the tenant's timezone — never the browser's. */
export function formatDateTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone,
  });
}

/** Today's calendar date (`YYYY-MM-DD`) in the tenant's timezone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;

/**
 * Time since joining, both as `YYYY-MM-DD` calendar dates. Whole months first ("2 yrs 3 mos"), whole
 * days under a month. Only meaningful while the employee is active — nothing records when someone left.
 */
export function tenureLabel(joinedAt: string, today: string, status: EmployeeStatus): string {
  if (status !== EmployeeStatus.Active) return "—";
  if (joinedAt > today) return "Not joined yet";

  const [joinedYear, joinedMonth, joinedDay] = joinedAt.split("-").map(Number) as [number, number, number];
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];

  let months = (year - joinedYear) * 12 + (month - joinedMonth);
  if (day < joinedDay) months -= 1;

  if (months >= 12) {
    const years = Math.floor(months / 12);
    const rest = months % 12;
    return rest ? `${plural(years, "yr")} ${plural(rest, "mo")}` : plural(years, "yr");
  }
  if (months >= 1) return plural(months, "mo");

  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${joinedAt}T00:00:00Z`)) / 86_400_000);
  return days === 0 ? "Joined today" : plural(days, "day");
}
