import { enqueue } from "../../jobs/enqueue.js";
import { todayInTimeZone, addDaysToIso, dateOfIso } from "../../lib/dates.js";
import { onPolicyPublished } from "../../lib/policy/publish-hooks.js";
import { ATTENDANCE_RULES } from "../../lib/policy/types/attendance-rules.js";
import { ATTENDANCE_PROCESS_JOB } from "./processing-job.js";

onPolicyPublished(ATTENDANCE_RULES, async (tx, event) => {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: event.tenantId }, select: { timezone: true } });
  const yesterday = addDaysToIso(todayInTimeZone(tenant.timezone), -1);
  if (event.effectiveFrom > yesterday) return;
  const firstDay = await tx.attendanceDay.findFirst({ orderBy: { date: "asc" }, select: { date: true } });
  if (!firstDay) return;
  const firstAffected = firstDay.date.toISOString().slice(0, 10) > event.effectiveFrom ? firstDay.date.toISOString().slice(0, 10) : event.effectiveFrom;
  // A broad reprocess is intentional: transferred employees and historical group membership must be included.
  // The day processor skips locks, pinned outcomes and unchanged hashes.
  for (let from = firstAffected, part = 0; from <= yesterday; from = addDaysToIso(from, 62), part += 1) {
    const to = addDaysToIso(from, Math.min(61, Math.round((dateOfIso(yesterday).getTime() - dateOfIso(from).getTime()) / 86400000)));
    await enqueue(tx, { tenantId: event.tenantId, type: ATTENDANCE_PROCESS_JOB,
      payload: { from, to, reason: "policy_change", actorUserId: event.actorUserId },
      idempotencyKey: `attendance-policy:${event.versionId}:${part}` });
  }
});
