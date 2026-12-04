// Display helpers for spec 46's screens. Dates are calendar days (`YYYY-MM-DD`) already in the tenant's calendar, so
// they are formatted in UTC — never shifted by the browser's time zone.

export const formatDay = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "3 days before joining", "on the joining day", "2 days after joining". */
export const offsetLabel = (days: number): string =>
  days === 0 ? "On the joining day" : days < 0 ? `${-days} day${days === -1 ? "" : "s"} before joining` : `${days} day${days === 1 ? "" : "s"} after joining`;

export const errorMessage = (err: unknown, fallback: string): string =>
  err && typeof err === "object" && "message" in err && typeof (err as { message: unknown }).message === "string" ? (err as { message: string }).message : fallback;
