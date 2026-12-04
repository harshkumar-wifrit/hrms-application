import { Router } from "express";
import { deadJobListQuerySchema } from "@hrms/shared";
import { withPlatformAdmin } from "../../middleware/with-platform-admin.js";
import * as jobsService from "./service.js";

// The queue is the platform's: a tenant admin gets 403 on every route here and hears about failures of their own
// integrations through notifications (NT-24, spec 30). No route returns a job's payload.
export const jobsRouter = Router();

jobsRouter.get(
  "/summary",
  withPlatformAdmin(async (_req, res) => {
    res.status(200).json(await jobsService.getJobSummary());
  }),
);

jobsRouter.get(
  "/dead",
  withPlatformAdmin(async (req, res) => {
    // A stale or hand-edited page number falls back to the first page instead of failing the request.
    res.status(200).json(await jobsService.listDeadJobs(deadJobListQuerySchema.parse(req.query)));
  }),
);

jobsRouter.post(
  "/:id/replay",
  withPlatformAdmin(async (req, res) => {
    await jobsService.replayJob(String(req.params.id), req.auth!.userId);
    res.status(200).json({ ok: true });
  }),
);

jobsRouter.post(
  "/:id/discard",
  withPlatformAdmin(async (req, res) => {
    await jobsService.discardJob(String(req.params.id), req.auth!.userId);
    res.status(200).json({ ok: true });
  }),
);
