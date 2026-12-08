import { z } from "zod";
import { describeRoute } from "../../openapi/registry.js";

const guard = { kind: "tenant", module: "attendance", permission: "attendance:check-in" } as const;
const view = z.looseObject({
  date: z.string(), zone: z.string(), provisional: z.literal(true), webPunchEnabled: z.boolean(),
  nextAction: z.enum(["in", "out", "break_start", "break_end"]),
  punches: z.array(z.looseObject({ id: z.string(), kind: z.string(), punchedAt: z.string(), reviewFlags: z.array(z.string()) })),
  // `result` is the Spec 50 evaluation of the day so far; `live` reads it for a workday still in progress.
  live: z.object({
    activity: z.enum(["not_clocked_in", "clocked_in", "on_break", "clocked_out"]), activityLabel: z.string(),
    state: z.enum(["on_time", "late", "missing_clock_out", "not_clocked_in", "no_shift", "day_result"]), stateLabel: z.string(),
    explanation: z.string(), attention: z.boolean(),
    review: z.object({ required: z.boolean(), reasons: z.array(z.string()) }), provisional: z.literal(true),
  }).optional().meta({ description: "Current activity and on-time / late reading of the day in progress. Absent only in the replay of a punch stored before this field existed." }),
});

describeRoute({ method: "get", path: "/api/attendance/me", operationId: "attendance.me", summary: "My provisional attendance", tag: "attendance", guard,
  responses: { 200: { description: "The authenticated employee's workday, punches and next suggested action.", schema: view } } });
describeRoute({ method: "get", path: "/api/attendance/me/eligibility", operationId: "attendance.eligibility", summary: "Is web attendance available to me", tag: "attendance", guard,
  description: "Resolves the employee's current workday and attendance policy only (no punches, no day evaluation). Used to decide whether My Attendance is offered; the punch route re-checks the policy on every punch.",
  responses: { 200: { description: "Whether web attendance is available, and why not.", schema: z.object({ available: z.boolean(), reason: z.enum(["web_punch_disabled", "policy_not_configured"]).nullable() }) } } });
describeRoute({ method: "post", path: "/api/attendance/punches", operationId: "attendance.punch", summary: "Clock in, clock out or record a tracked break", tag: "attendance", guard,
  description: "The server stamps the punch with its own time at receipt; the device clock is never trusted for a live punch. A `capturedAt` more than a minute old marks an offline punch (`offline_sync`); one ahead of the server is stored at the server time (`clock_drift`). The employee comes from the session, never the body. Repeating the same `idempotencyKey` returns the first response and writes nothing.",
  request: { body: z.object({ kind: z.enum(["in", "out", "break_start", "break_end"]), idempotencyKey: z.uuid(), capturedAt: z.iso.datetime({ offset: true }).optional(), location: z.unknown().optional() }), example: { kind: "in", idempotencyKey: "550e8400-e29b-41d4-a716-446655440000" } },
  responses: { 201: { description: "The provisional day after this punch. An idempotent retry returns the same body.", schema: view } }, errors: [400, 409, 429] });
