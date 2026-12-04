// Optional-holiday eligibility changes (spec 48). Eligibility is the `optional_holiday_eligibility` policy type
// (`lib/policy/types/optional-holiday-eligibility.ts`), published through the ordinary policy engine (spec 33:
// versioned, effective-dated, audited as `policy.publish`, refused inside a locked period). This file adds what a
// publish must also do: revalidate employees' FUTURE picks against the new rule and revoke, explicitly and audited,
// those it no longer allows (consumed picks are never touched). Registered on import; the policy service imports it.
import { writeAudit } from "../../lib/audit.js";
import { onPolicyPublished } from "../../lib/policy/publish-hooks.js";
import { OPTIONAL_HOLIDAY_ELIGIBILITY } from "../../lib/policy/types/optional-holiday-eligibility.js";
import { yearEnd, yearOf } from "./holiday-dates.js";
import { publishHolidayChanged } from "./holiday-events.js";
import { lockHolidayConfig } from "./holiday-locks.js";
import { findInvalidFuturePicks, revokePicks } from "./optional-picks.js";

onPolicyPublished(OPTIONAL_HOLIDAY_ELIGIBILITY, async (tx, event) => {
  await lockHolidayConfig(tx, event.tenantId, "exclusive");
  const ctx = { tenantId: event.tenantId, actorUserId: event.actorUserId };
  const revoked = await revokePicks(tx, ctx, await findInvalidFuturePicks(tx, event.tenantId));
  await writeAudit(tx, {
    tenantId: event.tenantId,
    actorUserId: event.actorUserId,
    action: "holiday.eligibility.changed",
    recordType: "PolicyVersion",
    recordId: event.versionId,
    diff: {
      scope: { from: null, to: event.scopeType === "none" ? "company" : `${event.scopeType}:${event.scopeId}` },
      effectiveFrom: { from: null, to: event.effectiveFrom },
      revokedPicks: { from: null, to: revoked },
    },
  });
  await publishHolidayChanged(tx, event.tenantId, {
    calendarId: null,
    changeType: "eligibility_changed",
    from: event.effectiveFrom,
    to: yearEnd(yearOf(event.effectiveFrom)),
    branchIds: event.scopeType === "branch" ? [event.scopeId] : null,
  });
});
