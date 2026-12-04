// Serves the API description and Swagger UI (spec 43). Mounted at DOCS_MOUNT in app.ts, ahead of API_MOUNTS and
// not in it, so the route sweeps (cross-tenant, permission matrix) never treat these as product routes.
import { Router, type RequestHandler } from "express";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";
import { AppError } from "../lib/errors.js";
import { withPlatformAdmin } from "../middleware/with-platform-admin.js";
import { buildOpenApiDocument, type OpenApiDocument } from "./build.js";
import "./index.js";

export type ApiDocsMode = "off" | "admin" | "open";

export const DOCS_MOUNT = "/api";
const OPENAPI_PATH = "/openapi.json";
const DOCS_PATH = "/docs";

// Swagger UI runs inline script and style, so the docs routes — and only these — relax the default policy.
// The default stays on every other route (app.ts applies helmet() globally). `upgrade-insecure-requests` is
// dropped here because it would turn the UI's own asset requests into https on a plain-http dev server.
const docsContentSecurityPolicy = helmet.contentSecurityPolicy({
  directives: {
    scriptSrc: ["'self'", "'unsafe-inline'"],
    styleSrc: ["'self'", "'unsafe-inline'"],
    imgSrc: ["'self'", "data:"],
    upgradeInsecureRequests: null,
  },
});

/** Lets the request through; as a `withPlatformAdmin` handler it makes the platform-admin check the gate. */
const pass: RequestHandler = (_req, _res, next) => next();

export const createDocsRouter = (mode: ApiDocsMode): Router => {
  const router = Router();

  // Off answers 404, not 403: do not reveal that the feature exists.
  if (mode === "off") {
    router.use([OPENAPI_PATH, DOCS_PATH], (_req, _res, next) => next(new AppError(404, "NOT_FOUND", "Not found")));
    return router;
  }

  const gate: RequestHandler = mode === "admin" ? withPlatformAdmin(pass) : pass;

  // Built on first use: a deployment that never opens the docs never pays for it.
  let document: OpenApiDocument | undefined;

  router.get(OPENAPI_PATH, gate, (_req, res) => {
    document ??= buildOpenApiDocument();
    res.json(document);
  });

  // Swagger UI links its assets relatively, so it must be served from `/api/docs/`, not `/api/docs`.
  const addTrailingSlash: RequestHandler = (req, res, next) => {
    const [pathname = "", query] = req.originalUrl.split("?");
    if (req.path === "/" && !pathname.endsWith("/")) {
      res.redirect(302, `${pathname}/${query ? `?${query}` : ""}`);
      return;
    }
    next();
  };

  router.use(
    DOCS_PATH,
    gate,
    docsContentSecurityPolicy,
    addTrailingSlash,
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      customSiteTitle: "HRMS API",
      // Groups start collapsed. Swagger UI paints only what is near the viewport, so with every group expanded the
      // first screen showed just `system` and `auth` (their descriptions are long); collapsed, all 18 group headers
      // are visible at first paint and each opens on click. No route or document content changes.
      swaggerOptions: { url: `${DOCS_MOUNT}${OPENAPI_PATH}`, displayRequestDuration: true, docExpansion: "none" },
    }),
  );

  return router;
};
