import { ApiError } from "@/lib/api-client";

/** `GET /api/holidays/options`. */
export type HolidayOptions = {
  today: string;
  branches: { id: string; name: string; code: string | null; status: string; legalEntityName: string }[];
  departments: { id: string; name: string }[];
  designations: { id: string; name: string }[];
};

/** A problem the form finds itself before sending anything, shown like the API's. */
export class FormProblem extends Error {
  readonly field?: string;

  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}

/** The API's own message (a locked period is named, a pick conflict counted), or a generic one. */
export function messageOf(err: unknown, fallback = "Something went wrong. Try again."): string {
  return err instanceof ApiError || err instanceof FormProblem ? err.message : fallback;
}

/** `field` of a validation error, so a form can show it under the right input. */
export function fieldOf(err: unknown): string | undefined {
  return err instanceof ApiError || err instanceof FormProblem ? err.field : undefined;
}
