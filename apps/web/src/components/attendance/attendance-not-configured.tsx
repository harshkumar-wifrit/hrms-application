import { Clock3 } from "lucide-react";

/**
 * Shown where the attendance card would be when the employee is eligible but no attendance rules policy applies today. It
 * names no policy, date or internal code: HR is the one who fixes it.
 */
export function AttendanceNotConfigured() {
  return (
    <section className="rounded-xl border bg-card p-5 text-center shadow-sm sm:p-7" aria-label="Today's attendance">
      <h2 className="mb-3 text-base font-semibold">Today&apos;s Attendance</h2>
      <Clock3 className="mx-auto mb-3 size-7 text-muted-foreground" aria-hidden="true" />
      <p className="font-medium">Attendance is not configured yet.</p>
      <p className="mt-1 text-sm text-muted-foreground">Please contact HR.</p>
    </section>
  );
}
