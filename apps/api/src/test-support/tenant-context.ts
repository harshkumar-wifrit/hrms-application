import { runWithTenantContext } from "../lib/tenant-scope.js";

/**
 * Runs `fn` inside tenant `tenantId`'s scoping context and awaits it *inside* that context.
 *
 * A Prisma query is a lazy thenable — it does not run until something awaits it. Returning one straight
 * out of a `runWithTenantContext` callback would therefore run it after the context has ended, and the
 * scoped client would (correctly) throw. Production handlers await inside the callback; tests use this.
 */
export const inTenant = <T>(tenantId: string, fn: () => PromiseLike<T> | T): Promise<T> =>
  runWithTenantContext(tenantId, async () => await fn());
