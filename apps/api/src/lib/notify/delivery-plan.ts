// The one decision `notify()` makes per recipient per email (spec 45): send it now, hold it until the recipient's quiet
// hours end, or put it in their daily digest. And the digest's own timing rules. Pure functions, no database.
//
// The rules, in order:
//   1. `urgent` (security, escalation) or `immediate` (PRD §16 "Immediately": NT-01, NT-04, NT-24) → now. Never held,
//      never digested.
//   2. `low`, the recipient has the digest on, and the category is not mandatory → the digest.
//   3. Inside the recipient's quiet window → held until it ends. A mandatory category is held too: mandatory means
//      "cannot be switched off", not "must wake you" (spec 45).
//   4. Otherwise → now.
// The in-app notice is never part of this: it is written at once, whatever the plan for the email.
import type { DeliveryPriority } from "@hrms/shared";
import { instantOfWallTime, localDateAndMinute, minutesOf, quietWindowEnd, type QuietWindow } from "./quiet-hours.js";

export type EmailPlan = { mode: "immediate" } | { mode: "held"; until: Date } | { mode: "digest" };

export type PlanInput = {
  deliveryPriority: DeliveryPriority;
  immediate: boolean;
  mandatory: boolean;
  digestEnabled: boolean;
  quietWindow: QuietWindow | null;
  timeZone: string;
  now: Date;
};

export const planEmail = (input: PlanInput): EmailPlan => {
  if (input.deliveryPriority === "urgent" || input.immediate) return { mode: "immediate" };
  if (input.deliveryPriority === "low" && input.digestEnabled && !input.mandatory) return { mode: "digest" };
  if (input.quietWindow) {
    const until = quietWindowEnd(input.now, input.quietWindow, input.timeZone);
    if (until) return { mode: "held", until };
  }
  return { mode: "immediate" };
};

// ── Daily digest (NTF-003) ────────────────────────────────────────────────────────────────────────

/**
 * Is the tenant's digest due on this tick? The tick runs every 15 minutes; it is due on any tick at or after the send
 * time on the tenant's wall clock. Once a user's digest for the day exists, later ticks find it and skip them, so "due
 * from the send time on" both recovers a missed tick and never sends twice.
 */
export const digestDue = (now: Date, sendAt: string, timeZone: string): { due: boolean; localDate: string } => {
  const { date, minute } = localDateAndMinute(now, timeZone);
  return { due: minute >= minutesOf(sendAt), localDate: date };
};

/**
 * Only notices raised before today's send time go into today's digest; anything later waits for tomorrow's — so a user
 * with nothing at the send time does not get a second "daily" email later in the day. Anything older and still unsent
 * is included, so a missed day is carried forward, never lost (spec 45 Q4). Never later than `now`: on a spring-forward
 * day a send time in the gap resolves to after the gap.
 */
export const digestCutoff = (now: Date, localDate: string, sendAt: string, timeZone: string): Date => {
  const sendInstant = instantOfWallTime(localDate, minutesOf(sendAt), timeZone);
  return sendInstant < now ? sendInstant : now;
};

export type PendingDigestItem = { deliveryId: string; userId: string; createdAt: Date };

/** Pending deliveries per user, oldest first, from before the cutoff. A user with nothing pending gets no group — no empty email. */
export const planDigests = (pending: readonly PendingDigestItem[], cutoff: Date): Map<string, string[]> => {
  const groups = new Map<string, string[]>();
  for (const item of [...pending].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    if (item.createdAt >= cutoff) continue;
    const list = groups.get(item.userId) ?? [];
    list.push(item.deliveryId);
    groups.set(item.userId, list);
  }
  return groups;
};

/** Namespaced per tenant by `enqueue()`: one send job per digest row. */
export const digestEmailJobKey = (digestId: string, round: string | number): string => `notification-digest:${digestId}:${round}`;

/** When a digest may go: now, unless that is inside the user's quiet hours — then when they end (spec 45 Q5). */
export const digestSendAfter = (now: Date, quietWindow: QuietWindow | null, timeZone: string): Date =>
  (quietWindow ? quietWindowEnd(now, quietWindow, timeZone) : null) ?? now;
