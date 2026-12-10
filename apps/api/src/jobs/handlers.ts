// Every job handler registers here. Both the API (whose `enqueue()` validates a payload against the handler's
// schema) and the worker call this once at startup, so they agree on which job types exist.
//
// Each handler arrives with the spec that needs it: notification email (30) is here; field re-encryption (27),
// document scanning and expiry (36), effective-dated events (35), SLA escalation and delegation (38) and import commits (41) follow as their own
// `registerJob(...)` calls below. A placeholder handler would be a fake feature.
import { z } from "zod";
import { ModuleCode } from "@hrms/shared";
import { EMAIL_JOB_TYPE } from "../lib/notify/notify.js";
import { applyDueEvents } from "../modules/core-hr/employment-history-service.js";
import { EMPLOYMENT_EVENTS_JOB_TYPE } from "../modules/core-hr/employment-join.js";
import { runExpiryScan } from "../modules/documents/document-expiry.js";
import { scanDocument } from "../modules/documents/document-scan.js";
import { DOCUMENT_EXPIRY_JOB_TYPE, DOCUMENT_SCAN_JOB_TYPE } from "../modules/documents/document-type-defaults.js";
import { DELEGATION_END_JOB_TYPE, SLA_SCAN_JOB_TYPE, runDelegationEnd, runSlaScan } from "../modules/approvals/sla-scan.js";
import { deliverEmail, emailJobPayloadSchema } from "../modules/notifications/email-job.js";
import { DIGEST_EMAIL_JOB_TYPE, DIGEST_TICK_JOB_TYPE, deliverDigest, digestEmailJobPayloadSchema, runDigestTick } from "../modules/notifications/digest-job.js";
import { IMPORT_COMMIT_JOB_TYPE, IMPORT_VALIDATE_JOB_TYPE } from "../modules/core-hr/import-service.js";
import { importCommitJobPayloadSchema, onImportCommitJobDead, runImportCommitJob } from "../modules/core-hr/import-commit-job.js";
import { importValidationJobPayloadSchema, onImportValidationJobDead, runImportValidationJob } from "../modules/core-hr/import-validation-job.js";
import { IMPORT_STAGING_PURGE_JOB_TYPE } from "../modules/core-hr/import-retention-defaults.js";
import { purgeImportStaging } from "../modules/core-hr/import-retention.js";
import { ONBOARDING_TASK_SCAN_JOB_TYPE } from "../modules/onboarding/onboarding-schedules.js";
import { runOnboardingTaskScan } from "../modules/onboarding/task-scan.js";
import { HOLIDAY_CHANGED_JOB_TYPE, deliverHolidayChanged, holidayChangedPayloadSchema } from "../modules/holidays/holiday-events.js";
import { ROSTER_CHANGED_JOB_TYPE, deliverRosterChanged, rosterChangedPayloadSchema } from "../modules/shifts/roster-events.js";
import { LOCATION_RETENTION_JOB, purgePunchLocations } from "../modules/attendance/location-retention.js";
import { ATTENDANCE_PROCESS_JOB, attendanceProcessPayload, runAttendanceProcess, runAttendanceProcessWindowed } from "../modules/attendance/processing-job.js";
import { onRosterChanged } from "../modules/shifts/roster-events.js";
import { onHolidayChanged } from "../modules/holidays/holiday-events.js";
import { MISSING_PUNCH_NOTICE_JOB, sendMissingPunchNotices } from "../modules/attendance/missing-punch-notice.js";
import { AUTO_CLOCK_OUT_JOB, autoClockOutPayload, runAutoClockOutJob } from "../modules/attendance/auto-clock-out.js";
import { ATTENDANCE_LOCK_REMINDER_JOB, sendAttendanceLockReminders } from "../modules/attendance/lock-reminders.js";
import { MAX_JOB_TIMEOUT_MS, registerJob } from "./registry.js";

let registered = false;

export const registerJobHandlers = (): void => {
  if (registered) return;
  registered = true;
  onRosterChanged(async (event) => { await runAttendanceProcessWindowed({ from: event.from, to: event.to, reason: "roster_change", employeeIds: event.employeeIds.length && !event.truncated ? event.employeeIds : undefined }); });
  onHolidayChanged(async (event) => { await runAttendanceProcessWindowed({ from: event.from, to: event.to, reason: "holiday_change", employeeIds: event.employeeIds.length && !event.truncated ? event.employeeIds : undefined }); });

  // Retries use the queue's own backoff (1, 5, 25, 125 minutes); the handler marks the delivery `failed` on the last.
  registerJob(EMAIL_JOB_TYPE, {
    schema: emailJobPayloadSchema,
    idempotent: true,
    timeoutMs: 60_000,
    handler: async (payload, context) => {
      await deliverEmail(payload.deliveryId, { attempt: context.attempt, maxAttempts: context.maxAttempts });
    },
  });

  // Spec 45 (NTF-003): the tenant's 15-minute schedule builds each user's daily digest once the company's send time has
  // passed. A rerun finds each user's digest for the day already there; one user's failure retries the tick.
  registerJob(DIGEST_TICK_JOB_TYPE, {
    schema: z.object({}),
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async () => {
      await runDigestTick();
    },
  });

  // Spec 45: sends one digest. Same retry rule as the email job; the last attempt marks it failed and tells the admins.
  registerJob(DIGEST_EMAIL_JOB_TYPE, {
    schema: digestEmailJobPayloadSchema,
    idempotent: true,
    timeoutMs: 60_000,
    handler: async (payload, context) => {
      await deliverDigest(payload.digestId, { attempt: context.attempt, maxAttempts: context.maxAttempts });
    },
  });

  // Spec 35: the tenant's daily schedule (00:05 in its time zone) applies the employment events whose date has come.
  // Runs in the tenant's context; a second run finds nothing left (each event is applied under the employee's row lock).
  registerJob(EMPLOYMENT_EVENTS_JOB_TYPE, {
    schema: z.object({}),
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async () => {
      await applyDueEvents();
    },
  });

  // Spec 36: one uploaded document's scan, enqueued when the upload is confirmed and run once the upload link has
  // closed. A rerun finds the document already decided. The last attempt quarantines a file that could not be scanned.
  registerJob(DOCUMENT_SCAN_JOB_TYPE, {
    schema: z.object({ documentId: z.string().min(1) }),
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async (payload, context) => {
      await scanDocument(payload.documentId, { attempt: context.attempt, maxAttempts: context.maxAttempts });
    },
  });

  // Spec 36 (AU-05): the tenant's daily schedule (00:15 in its time zone) sends NT-12 at each lead time, once.
  registerJob(DOCUMENT_EXPIRY_JOB_TYPE, {
    schema: z.object({}),
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async () => {
      await runExpiryScan();
    },
  });

  // Spec 46 (ONB-002, NT-19, W-4 step 6): the tenant's daily scan (00:25) runs day one for confirmed joinings and sends
  // each task's reminder and overdue notice once. A rerun finds every notice already claimed.
  registerJob(ONBOARDING_TASK_SCAN_JOB_TYPE, {
    schema: z.object({}),
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async () => {
      await runOnboardingTaskScan();
    },
  });

  // Spec 38 (APR-004, AU-04): the tenant's five-minute schedule sends the 50 % and 90 % reminders and escalates a step
  // whose time has run out. A rerun finds the reminders recorded and the escalated step no longer pending.
  registerJob(SLA_SCAN_JOB_TYPE, {
    schema: z.object({}),
    idempotent: true,
    timeoutMs: 4 * 60_000,
    handler: async () => {
      await runSlaScan();
    },
  });

  // Spec 38 (APR-003): the tenant's daily schedule (00:10 in its time zone) closes delegations past their last day.
  registerJob(DELEGATION_END_JOB_TYPE, {
    schema: z.object({}),
    idempotent: true,
    timeoutMs: 60_000,
    handler: async () => {
      await runDelegationEnd();
    },
  });

  // Spec 41 (PLT-009, AC-08, NT-24): commits one confirmed import batch in one transaction (its own time limit is
  // shorter than this job's, so it rolls back first). Retries use the queue's backoff; after the last attempt the
  // dead-letter hook marks the batch `failed` and tells the uploader. A rerun finds the batch no longer `committing`.
  registerJob(IMPORT_COMMIT_JOB_TYPE, {
    schema: importCommitJobPayloadSchema,
    idempotent: true,
    timeoutMs: MAX_JOB_TIMEOUT_MS,
    handler: async (payload, context) => {
      await runImportCommitJob(payload, context);
    },
    onDead: onImportCommitJobDead,
  });

  // Spec 41 (validation as a job): validates one uploaded batch. Same retry and dead-letter rules as the commit; the
  // dead-letter hook marks the batch `failed` (from `validating`) and tells the uploader.
  registerJob(IMPORT_VALIDATE_JOB_TYPE, {
    schema: importValidationJobPayloadSchema,
    idempotent: true,
    timeoutMs: MAX_JOB_TIMEOUT_MS,
    handler: async (payload, context) => {
      await runImportValidationJob(payload, context);
    },
    onDead: onImportValidationJobDead,
  });

  // Spec 42 (Phase 1 retention): the tenant's daily schedule (00:20 in its time zone) erases encrypted import staging
  // that has outlived its window. Runs in the tenant's context; a rerun finds nothing left to erase.
  registerJob(IMPORT_STAGING_PURGE_JOB_TYPE, {
    schema: z.object({}),
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async () => {
      await purgeImportStaging();
    },
  });

  // Spec 48: `holiday.changed`, written in the transaction of the change. Calls the listeners attendance (53) and leave
  // (60) register; none exist yet, so it completes at once. At least once: listeners recompute, they never apply deltas.
  registerJob(HOLIDAY_CHANGED_JOB_TYPE, {
    schema: holidayChangedPayloadSchema,
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async (payload) => {
      await deliverHolidayChanged(payload);
    },
  });

  // Spec 49: `roster.changed`, written in the transaction of a schedule change that touches today or a past day. Calls the
  // listeners attendance recomputation (53) registers; none exist yet, so it completes at once. At least once.
  registerJob(ROSTER_CHANGED_JOB_TYPE, {
    schema: rosterChangedPayloadSchema,
    idempotent: true,
    timeoutMs: 5 * 60_000,
    handler: async (payload) => {
      await deliverRosterChanged(payload);
    },
  });

  registerJob(LOCATION_RETENTION_JOB, { schema: z.object({}), idempotent: true, timeoutMs: 5 * 60_000,
    handler: async () => { await purgePunchLocations(); } });
  // Section 14: attendance work serves the attendance module, so a suspended attendance module does not process or notify.
  registerJob(ATTENDANCE_PROCESS_JOB, { schema: attendanceProcessPayload, idempotent: true, timeoutMs: MAX_JOB_TIMEOUT_MS, module: ModuleCode.Attendance,
    handler: async (payload) => {
      const outcome = await runAttendanceProcess(payload);
      // The runner keeps no handler result, so a blocked run is reported here by count (no names, no values). Its days stay
      // unprocessed; the catch-up re-checks them while a policy covers them, and the history shows them as "Processing blocked".
      const blocked = (outcome.window?.blocked ?? 0) + (outcome.catchUp?.blocked ?? 0);
      if (blocked > 0) console.warn(`[attendance.process] ${blocked} employee-day(s) blocked by missing attendance policy; they stay unprocessed until it is published`);
      // A run that did not reach the end of the history says so: the continuation is queued, so the result is not final yet.
      if (outcome.catchUp?.nextCursor) console.log(`[attendance.process] catch-up paused at ${outcome.catchUp.nextCursor}; a continuation is queued`);
    } });
  // Automatic clock-out: closes sessions open past their recorded deadline. Idempotent (one closure per Clock In, by key).
  // The scheduled run (`{}`) also queues the day's history sweep; a pass stopped at a bound queues its own continuation.
  registerJob(AUTO_CLOCK_OUT_JOB, { schema: autoClockOutPayload, idempotent: true, timeoutMs: 5 * 60_000, module: ModuleCode.Attendance,
    handler: async (payload) => {
      const outcome = await runAutoClockOutJob(payload);
      if (outcome.closed > 0) console.log(`[attendance.auto-clock-out] ${outcome.mode}: closed ${outcome.closed} session(s) for review`);
      if (outcome.nextCursor) console.log(`[attendance.auto-clock-out] ${outcome.mode} paused at ${outcome.nextCursor.at}; a continuation is queued`);
    } });
  registerJob(MISSING_PUNCH_NOTICE_JOB, { schema: z.object({}), idempotent: true, timeoutMs: 5 * 60_000, module: ModuleCode.Attendance,
    handler: async () => { await sendMissingPunchNotices(); } });
  registerJob(ATTENDANCE_LOCK_REMINDER_JOB, { schema: z.object({}), idempotent: true, timeoutMs: 5 * 60_000, module: ModuleCode.Attendance,
    handler: async () => { await sendAttendanceLockReminders(); } });
};
