// The two routes that live on the app, not on a router, so enumerateRoutes(API_MOUNTS) never sees them.
// `openapi.test.ts` lists them in SYSTEM_ROUTES instead.
import { z } from "zod";
import { describeRoute } from "./registry.js";

describeRoute({
  method: "get",
  path: "/health",
  operationId: "system.health",
  summary: "Is the API up",
  tag: "system",
  guard: { kind: "public" },
  responses: { 200: { description: "The API process is running.", schema: z.object({ status: z.literal("ok") }) } },
});

describeRoute({
  method: "get",
  path: "/health/worker",
  operationId: "system.workerHealth",
  summary: "Is a background-job worker alive",
  description: "503 when no worker has ticked in 3 minutes, so a monitor can alert on the status code alone. Carries counts only.",
  tag: "system",
  guard: { kind: "public" },
  responses: {
    200: {
      description: "A worker has ticked recently.",
      schema: z.object({
        status: z.literal("ok"),
        lastTickAt: z.string().nullable(),
        workers: z.number().int(),
        queue: z.object({ waiting: z.number().int(), running: z.number().int(), dead: z.number().int() }),
      }),
    },
    503: {
      description: "No worker has ticked recently (`status: down`), or the check itself failed (`status: unavailable`).",
      schema: z.looseObject({ status: z.enum(["down", "unavailable"]) }),
    },
  },
});
