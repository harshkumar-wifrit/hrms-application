// Wall-clock shift times to UTC instants (spec 49 §15). A shift's "09:00" is local time in the branch's zone on a date;
// the database stores the instant in UTC. Pure: no database, no clock except the arguments.
//
// Nonexistent local times (a spring-forward gap, e.g. 01:30 in London on 29 March 2026) resolve with the offset in force
// BEFORE the gap, so the time moves forward by the gap's length (01:30 → 02:30 BST). Ambiguous local times (the
// autumn repeat, e.g. 01:30 on 25 October 2026 in London) resolve to the EARLIER instant, the first occurrence.
// Both rules are recorded in decisions-made.md and tested.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (zone: string): Intl.DateTimeFormat => {
  let formatter = formatterCache.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(zone, formatter);
  }
  return formatter;
};

/** Is `zone` an IANA time zone this runtime knows? */
export const isValidIanaZone = (zone: string): boolean => {
  if (zone.trim() !== zone || zone.length === 0 || zone.length > 60) return false;
  try {
    formatterFor(zone);
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** The zone's offset from UTC, in minutes, at an instant (positive east of Greenwich). */
export const offsetMinutesAt = (zone: string, instantMs: number): number => {
  const parts = formatterFor(zone).formatToParts(new Date(instantMs));
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(instantMs / 1000) * 1000) / MINUTE_MS);
};

/** The naive wall-clock reading of a date and "HH:MM", as if it were UTC. */
const naiveMs = (isoDate: string, time: string): number => {
  const [year, month, day] = isoDate.split("-").map(Number);
  const [hours, minutes] = time.split(":").map(Number);
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1, hours ?? 0, minutes ?? 0);
};

/**
 * The UTC instant of a local wall-clock time (`YYYY-MM-DD`, `HH:MM`) in a zone. See the file header for the gap and
 * overlap rules. Returns a Date.
 */
export const zonedInstant = (isoDate: string, time: string, zone: string): Date => {
  const naive = naiveMs(isoDate, time);
  // Offsets in force a day either side of the local time cover both sides of any transition.
  const offsets = [...new Set([offsetMinutesAt(zone, naive - DAY_MS), offsetMinutesAt(zone, naive + DAY_MS)])];
  // A candidate is real only if the zone's offset AT that instant is the offset used to reach it.
  const valid = offsets.flatMap((offset) => {
    const instant = naive - offset * MINUTE_MS;
    return offsetMinutesAt(zone, instant) === offset ? [instant] : [];
  });
  if (valid.length > 0) return new Date(Math.min(...valid));
  // Nonexistent local time: the offset before the gap moves it forward by the gap's length.
  return new Date(naive - offsetMinutesAt(zone, naive - DAY_MS) * MINUTE_MS);
};

/** Shift a `YYYY-MM-DD` by whole days. */
export const addIsoDays = (isoDate: string, days: number): string => {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
};

/** One period of a branch's zone history (see the Branch model): `from`..`to` inclusive, `timezone` null = the tenant's. */
export type ZonePeriod = { timezone: string | null; from: string; to: string };

/**
 * The zone that applies on an attendance date for a branch. `current` is the zone from `currentFrom` on (null from =
 * always, so it applies to every date not covered by the history). Returns null for "the tenant's zone".
 */
export const zoneOnDate = (
  isoDate: string,
  branch: { timezone: string | null; timezoneFrom: string | null; history: readonly ZonePeriod[] } | null,
): string | null => {
  if (!branch) return null;
  for (const period of branch.history) {
    if (period.from <= isoDate && isoDate <= period.to) return period.timezone;
  }
  if (branch.timezoneFrom === null || isoDate >= branch.timezoneFrom) return branch.timezone;
  return null;
};

/** Parses a stored `timezoneHistory` JSON value into well-formed periods; anything malformed is ignored, never trusted. */
export const parseZoneHistory = (value: unknown): ZonePeriod[] => {
  if (!Array.isArray(value)) return [];
  const periods: ZonePeriod[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { timezone, from, to } = entry as Record<string, unknown>;
    const isDay = (day: unknown): day is string => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day);
    if (!isDay(from) || !isDay(to) || from > to) continue;
    if (timezone !== null && typeof timezone !== "string") continue;
    periods.push({ timezone: timezone ?? null, from, to });
  }
  return periods.sort((a, b) => a.from.localeCompare(b.from));
};
