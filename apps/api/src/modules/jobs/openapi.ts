import { z } from "zod";
import { deadJobListQuerySchema } from "@hrms/shared";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, okBody, pageOf, row } from "../../openapi/common.js";

const counts = z.object({
  queued: z.number().int(),
  running: z.number().int(),
  succeeded: z.number().int(),
  failed: z.number().int(),
  dead: z.number().int(),
});

describeRoute({
  method: "get",
  path: "/api/jobs/summary",
  operationId: "jobs.summary",
  summary: "Job counts by status and type",
  tag: "jobs",
  guard: { kind: "platform" },
  responses: {
    200: {
      description: "Counts.",
      schema: z.object({ byStatus: counts, byType: z.array(z.object({ type: z.string(), counts, total: z.number().int() })) }),
    },
  },
});

describeRoute({
  method: "get",
  path: "/api/jobs/dead",
  operationId: "jobs.listDead",
  summary: "The dead-letter list",
  description: "Jobs that ran out of attempts. A job's payload is never returned: it can hold personal data.",
  tag: "jobs",
  guard: { kind: "platform" },
  request: { query: deadJobListQuerySchema },
  responses: {
    200: {
      description: "A page of dead jobs.",
      schema: pageOf(
        row({
          id: z.string(),
          type: z.string(),
          tenant: z.object({ id: z.string(), name: z.string() }).nullable(),
          attempts: z.number().int(),
          maxAttempts: z.number().int(),
          lastError: z.string().nullable(),
          createdAt: isoTimestamp,
          finishedAt: isoTimestamp.nullable(),
        }),
      ),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/jobs/:id/replay",
  operationId: "jobs.replay",
  summary: "Replay a dead job",
  description: "Puts it back in the queue with fresh attempts. A job that is not dead is a 409.",
  tag: "jobs",
  guard: { kind: "platform" },
  request: { params: { id: "Job id" } },
  responses: { 200: { description: "Queued again.", schema: okBody } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/jobs/:id/discard",
  operationId: "jobs.discard",
  summary: "Discard a dead job",
  description: "Deletes it. A job that is not dead is a 409.",
  tag: "jobs",
  guard: { kind: "platform" },
  request: { params: { id: "Job id" } },
  responses: { 200: { description: "Discarded.", schema: okBody } },
  errors: [409],
});
