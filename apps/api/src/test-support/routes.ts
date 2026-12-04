import type { Router } from "express";

export type MountedRoute = {
  /** `"METHOD /base/path"` — the key the route manifest uses. */
  key: string;
  method: string;
  path: string;
  /** The route's handlers in order: rate limiters, then the guard, then the handler. A guard carries a tag (lib/route-guard.ts). */
  handlers: unknown[];
};

// Express 5 keeps `stack` on a router and `path`/`methods` on each route, but not the path a router
// was mounted at — which is why `API_MOUNTS` is its own list rather than something read back off `app`.
type RouteLayer = {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: unknown }[] };
  handle?: { stack?: unknown };
};

const joinPath = (base: string, routePath: string): string => {
  const joined = routePath === "/" ? base : `${base}${routePath}`;
  return joined.length > 1 ? joined.replace(/\/+$/, "") : joined;
};

/** Every (method, path) the given mounts expose, in registration order. */
export const enumerateRoutes = (mounts: ReadonlyArray<readonly [string, Router]>): MountedRoute[] => {
  const routes: MountedRoute[] = [];

  for (const [base, router] of mounts) {
    const stack = (router as unknown as { stack: RouteLayer[] }).stack;
    for (const layer of stack) {
      if (layer.route) {
        const path = joinPath(base, layer.route.path);
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (!enabled || method === "_all") continue;
          routes.push({
            key: `${method.toUpperCase()} ${path}`,
            method: method.toUpperCase(),
            path,
            handlers: layer.route.stack.map((entry) => entry.handle),
          });
        }
      } else if (layer.handle && "stack" in layer.handle) {
        // A router mounted inside a router: its routes are invisible here, so refuse rather than skip them.
        throw new Error(
          `Router mounted at ${base} contains a nested router. The route sweep cannot see inside it — ` +
            "extend enumerateRoutes() before adding one.",
        );
      }
    }
  }

  return routes;
};

/** `/api/tenants/:id/modules/:moduleCode` → `/api/tenants/x/modules/x`. */
export const fillPathParams = (path: string, value = "x"): string => path.replace(/:[A-Za-z0-9_]+/g, value);
