// Spec 45 — the per-email plan (now / held / digest) and the digest's timing rules. Pure; no database.
import { describe, expect, it } from "vitest";
import { digestCutoff, digestDue, digestEmailJobKey, digestSendAfter, planDigests, planEmail, type PlanInput } from "./delivery-plan.js";

const NIGHT = { from: "21:00", to: "08:00" };
const IST = "Asia/Kolkata";
const NY = "America/New_York";
const AT_2230_IST = new Date("2026-12-03T17:00:00Z");
const AT_1200_IST = new Date("2026-12-03T06:30:00Z");

const base: PlanInput = { deliveryPriority: "normal", immediate: false, mandatory: false, digestEnabled: false, quietWindow: NIGHT, timeZone: IST, now: AT_2230_IST };

describe("planEmail", () => {
  it("spec 45 test 2: a normal notice at 22:30 is held until 08:00 tenant time", () => {
    expect(planEmail(base)).toEqual({ mode: "held", until: new Date("2026-12-04T02:30:00Z") });
  });

  it("spec 45 test 2: an urgent one (password reset) is sent at once", () => {
    expect(planEmail({ ...base, deliveryPriority: "urgent", mandatory: true })).toEqual({ mode: "immediate" });
  });

  it("PRD §16 'Immediately' types (NT-01, NT-04, NT-24) go at once even in quiet hours, and are never digested", () => {
    expect(planEmail({ ...base, immediate: true })).toEqual({ mode: "immediate" });
    expect(planEmail({ ...base, immediate: true, digestEnabled: true })).toEqual({ mode: "immediate" });
  });

  it("outside the window, or with no window, it is sent now", () => {
    expect(planEmail({ ...base, now: AT_1200_IST })).toEqual({ mode: "immediate" });
    expect(planEmail({ ...base, quietWindow: null })).toEqual({ mode: "immediate" });
  });

  it("low + digest on → digest (day or night); low + digest off → held in quiet hours, now otherwise", () => {
    expect(planEmail({ ...base, deliveryPriority: "low", digestEnabled: true })).toEqual({ mode: "digest" });
    expect(planEmail({ ...base, deliveryPriority: "low", digestEnabled: true, now: AT_1200_IST })).toEqual({ mode: "digest" });
    expect(planEmail({ ...base, deliveryPriority: "low" }).mode).toBe("held");
    expect(planEmail({ ...base, deliveryPriority: "low", now: AT_1200_IST }).mode).toBe("immediate");
  });

  it("spec 45 test 4: a normal notice and a mandatory one are never digested", () => {
    expect(planEmail({ ...base, digestEnabled: true }).mode).not.toBe("digest");
    expect(planEmail({ ...base, deliveryPriority: "low", mandatory: true, digestEnabled: true }).mode).not.toBe("digest");
  });

  it("a mandatory, non-urgent notice still waits for quiet hours (mandatory = cannot be switched off, not must wake you)", () => {
    expect(planEmail({ ...base, mandatory: true }).mode).toBe("held");
  });
});

describe("digest timing", () => {
  it("is due from the send time on, on the tenant's wall clock", () => {
    expect(digestDue(new Date("2026-12-04T02:59:00Z"), "08:30", IST)).toEqual({ due: false, localDate: "2026-12-04" }); // 08:29
    expect(digestDue(new Date("2026-12-04T03:00:00Z"), "08:30", IST)).toEqual({ due: true, localDate: "2026-12-04" }); // 08:30
    expect(digestDue(new Date("2026-12-04T05:30:00Z"), "08:30", IST).due).toBe(true); // 11:00 — a missed tick is recovered
  });

  it("two tenants in different zones at one instant: due in one, not the other", () => {
    const instant = new Date("2026-12-04T03:00:00Z"); // 08:30 IST, 22:00 EST the day before
    expect(digestDue(instant, "08:30", IST).due).toBe(true);
    expect(digestDue(instant, "08:30", NY)).toEqual({ due: true, localDate: "2026-12-03" });
    expect(digestDue(instant, "23:00", NY).due).toBe(false);
  });

  it("the cutoff is today's send time, never later than now — so a notice after it waits for tomorrow", () => {
    expect(digestCutoff(new Date("2026-12-04T05:30:00Z"), "2026-12-04", "08:30", IST)).toEqual(new Date("2026-12-04T03:00:00Z"));
  });

  it("on a spring-forward day a send time inside the gap resolves after it, and the cutoff is capped at now", () => {
    const now = new Date("2026-03-08T07:00:00Z"); // 03:00 EDT, straight after the gap
    expect(digestDue(now, "02:30", NY).due).toBe(true);
    expect(digestCutoff(now, "2026-03-08", "02:30", NY)).toEqual(now);
  });

  it("three low notices → one group of three; none → no group (no empty email)", () => {
    const cutoff = new Date("2026-12-04T03:00:00Z");
    const items = ["a", "b", "c"].map((id, i) => ({ deliveryId: id, userId: "u1", createdAt: new Date(Date.UTC(2026, 11, 3, 5 + i)) }));
    expect([...planDigests(items, cutoff)]).toEqual([["u1", ["a", "b", "c"]]]);
    expect(planDigests([], cutoff).size).toBe(0);
  });

  it("items at or after the cutoff wait; users are kept apart; older (missed-day) items are included", () => {
    const cutoff = new Date("2026-12-04T03:00:00Z");
    const groups = planDigests(
      [
        { deliveryId: "late", userId: "u1", createdAt: new Date("2026-12-04T03:00:00Z") },
        { deliveryId: "x", userId: "u2", createdAt: new Date("2026-12-03T10:00:00Z") },
        { deliveryId: "old", userId: "u2", createdAt: new Date("2026-12-01T10:00:00Z") },
      ],
      cutoff,
    );
    expect([...groups]).toEqual([["u2", ["old", "x"]]]);
  });

  it("the send job key is stable per digest and round", () => {
    expect(digestEmailJobKey("d1", 0)).toBe(digestEmailJobKey("d1", 0));
    expect(digestEmailJobKey("d1", 0)).not.toBe(digestEmailJobKey("d2", 0));
  });

  it("spec 45 Q5: a digest whose send time is inside the user's quiet hours waits for them to end", () => {
    const now = new Date("2026-12-04T03:00:00Z"); // 08:30 IST
    expect(digestSendAfter(now, null, IST)).toEqual(now);
    expect(digestSendAfter(now, { from: "22:00", to: "09:00" }, IST)).toEqual(new Date("2026-12-04T03:30:00Z")); // 09:00 IST
    expect(digestSendAfter(now, NIGHT, IST)).toEqual(now); // 08:30 is after 08:00
  });
});
