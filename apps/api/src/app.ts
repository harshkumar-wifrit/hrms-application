import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express, type Router } from "express";
import helmet from "helmet";
import { registerJobHandlers } from "./jobs/handlers.js";
import { getWorkerHealth } from "./jobs/health.js";
import { env } from "./lib/env.js";
import { mfaPolicy } from "./lib/mfa/policy.js";
import { createLocalStorageRouter, LOCAL_STORAGE_MOUNT } from "./lib/storage/local-storage-router.js";
import { getStorageProvider, LocalDiskStorageProvider } from "./lib/storage/storage-provider.js";
import { errorHandler } from "./middleware/error-handler.js";
import { CORRELATION_ID_HEADER, correlationId, requestContext } from "./middleware/request-context.js";
import { createDocsRouter, DOCS_MOUNT } from "./openapi/docs-router.js";
import { authRouter } from "./modules/auth/routes.js";
import { coreHrRouter } from "./modules/core-hr/routes.js";
import { devicesRouter } from "./modules/devices/routes.js";
import { approvalsRouter } from "./modules/approvals/routes.js";
import { documentsRouter } from "./modules/documents/routes.js";
import { jobsRouter } from "./modules/jobs/routes.js";
import { platformAdminsRouter } from "./modules/platform-admins/routes.js";
import { notificationAdminRouter, notificationsRouter } from "./modules/notifications/routes.js";
import { registerProfileChangeSource } from "./modules/self-service/profile-change-service.js";
import { selfServiceRouter } from "./modules/self-service/routes.js";
import { resignationRouter } from "./modules/resignations/routes.js";
import { holidaysRouter } from "./modules/holidays/routes.js";
import { rosterRouter, shiftsRouter } from "./modules/shifts/routes.js";
import { registerResignationSource } from "./modules/resignations/service.js";
import { essJoiningRouter, onboardingRouter, tasksRouter } from "./modules/onboarding/routes.js";
import { settingsRouter } from "./modules/settings/routes.js";
import { tenantsRouter } from "./modules/tenants/routes.js";
import { attendanceRouter } from "./modules/attendance/routes.js";
import { leaveRouter } from "./modules/leave/routes.js";
import { registerRegularizationSource } from "./modules/attendance/regularization-service.js";

// The single list of mounted routers. createApp() iterates it, and the integration suite walks it to
// generate its route-isolation cases, so a router added here is picked up by both and cannot drift.
export const API_MOUNTS: ReadonlyArray<readonly [string, Router]> = [
  ["/api/auth", authRouter],
  ["/api/tenants", tenantsRouter],
  ["/api/platform-admins", platformAdminsRouter],
  ["/api/devices", devicesRouter],
  ["/api/jobs", jobsRouter],
  ["/api/core-hr", coreHrRouter],
  ["/api/documents", documentsRouter],
  ["/api/settings", settingsRouter],
  // The tenant admin's delivery log and template overrides live under Settings, but belong to the notifications module.
  ["/api/settings", notificationAdminRouter],
  ["/api/notifications", notificationsRouter],
  ["/api/approvals", approvalsRouter],
  ["/api/self-service", selfServiceRouter],
  ["/api/resignations", resignationRouter],
  ["/api/holidays", holidaysRouter],
  // Spec 49: the shift master (`shift:manage`) and the roster (`attendance:read` to read, `roster:assign` to change).
  ["/api/shifts", shiftsRouter],
  ["/api/roster", rosterRouter],
  ["/api/attendance", attendanceRouter],
  ["/api/leave", leaveRouter],
  // Spec 46: onboarding templates and joinings, module tasks, and the joiner's own joining form.
  ["/api/onboarding", onboardingRouter],
  ["/api/tasks", tasksRouter],
  ["/api/ess/joining", essJoiningRouter],
];

export const createApp = (): Express => {
  const app = express();

  // The API enqueues jobs, and enqueue() validates a payload against its handler's schema, so it knows the same
  // job types the worker does.
  registerJobHandlers();

  // The request types the approval engine can route (spec 40): a source type must be registered before it is submitted
  // or decided, and spec 39's chain screen lists the registered ones.
  registerProfileChangeSource();
  registerResignationSource();
  registerRegularizationSource();

  // Whether Super Admin, Payroll Admin and platform admins are held to a second factor (spec 32). Production cannot turn it off.
  mfaPolicy.enforceRequired = env.MFA_ENFORCEMENT === "on";

  const allowedOrigins = env.WEB_ORIGIN.split(",").filter(Boolean);

  // `req.ip` (audit rows, rate limits) is the client's only if Express knows how many proxies to skip.
  if (env.TRUST_PROXY_HOPS > 0) app.set("trust proxy", env.TRUST_PROXY_HOPS);

  app.use(correlationId());
  app.use(helmet());
  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      // Browsers hide non-safelisted response headers from scripts unless exposed.
      exposedHeaders: [CORRELATION_ID_HEADER, "Content-Disposition", "Server-Timing"],
    }),
  );
  app.use(express.json());
  app.use(cookieParser());
  // After the body parsers: a stream callback they register would otherwise lose the async context.
  app.use(requestContext());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Is a worker alive, and how deep is the queue (spec 29). Public like /health: it carries counts only. 503 when
  // no worker has ticked recently, so a monitor can alert on the status code alone.
  app.get("/health/worker", async (_req, res) => {
    try {
      const health = await getWorkerHealth();
      res.status(health.status === "ok" ? 200 : 503).json(health);
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });

  // The API description and Swagger UI (spec 43). Before API_MOUNTS and not in it: these are not product routes.
  app.use(DOCS_MOUNT, createDocsRouter(env.API_DOCS));

  // The local document store's signed links (spec 36). Development and tests only — env.ts refuses `local` in production.
  if (env.STORAGE_PROVIDER === "local") {
    const storage = getStorageProvider();
    if (storage instanceof LocalDiskStorageProvider) app.use(LOCAL_STORAGE_MOUNT, createLocalStorageRouter(storage));
  }

  for (const [base, router] of API_MOUNTS) {
    app.use(base, router);
  }

  app.use(errorHandler);

  return app;
};
