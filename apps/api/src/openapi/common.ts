// Response building blocks shared by the modules' openapi.ts files. Request bodies and queries come from
// @hrms/shared; these are only the small, repeated response shapes.
import { z } from "zod";

/** `{ ok: true }` — what a mutation with nothing to return answers. */
export const okBody = z.object({ ok: z.literal(true) });

/** `{ items: [...] }` — what a list answers. */
export const itemsOf = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item) });

/** `{ item: ... }` — what a create/edit answers. */
export const itemOf = <T extends z.ZodType>(item: T) => z.object({ item });

/** A page of rows, as the paged lists return it. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), total: z.number().int(), page: z.number().int(), pageSize: z.number().int() });

/** A service's row shape is described by the fields the web reads; anything else it returns stays allowed. */
export const row = <T extends z.ZodRawShape>(shape: T) => z.looseObject(shape);

export const isoTimestamp = z.string().meta({ format: "date-time" });
