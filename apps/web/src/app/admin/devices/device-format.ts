const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "2 h ago" style age of a device's last contact; a device that has never been seen says so. */
export function formatLastSeen(iso: string | null, now: Date): string {
  if (!iso) return "Never";

  const ageMs = now.getTime() - new Date(iso).getTime();
  if (ageMs < MINUTE) return "Just now";
  if (ageMs < HOUR) return `${Math.floor(ageMs / MINUTE)} min ago`;
  if (ageMs < DAY) return `${Math.floor(ageMs / HOUR)} h ago`;
  if (ageMs < 30 * DAY) return `${Math.floor(ageMs / DAY)} d ago`;
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

/** Full date and time for a tooltip / the unknown-SN table, in the viewer's locale (platform pages have no tenant timezone). */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
