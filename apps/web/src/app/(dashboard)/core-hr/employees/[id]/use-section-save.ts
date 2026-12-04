"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { z } from "zod";
import type { DuplicateMatch, EmployeeDetail, EmployeeDetailResponse } from "@hrms/shared";
import { apiClient, ApiError } from "@/lib/api-client";
import { duplicateMatchesOf } from "../form-parts";

/** Errors keyed by the dotted path of the input they belong to: `dateOfBirth`, `currentAddress.city`, `items.2.name`. */
export type FieldErrors = Record<string, string>;

/**
 * What every section sheet does on Save (spec 34): validate with the shared schema, send the section on its own route,
 * and report what came back — a field error under its input, a suspected duplicate as a warning that asks for a reason,
 * anything else above the buttons. On success the sheet closes and the page shows the record the API answered with.
 */
export function useSectionSave({ onSaved, onClose }: { onSaved: (item: EmployeeDetail) => void; onClose: () => void }) {
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateMatch[] | null>(null);

  async function save<T>(
    schema: z.ZodType<unknown, T>,
    raw: T,
    request: { method: "PUT" | "POST" | "PATCH"; path: string; success: string },
  ): Promise<void> {
    setFormError(null);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) errors[issue.path.join(".")] ??= issue.message;
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      const response = await apiClient<EmployeeDetailResponse>(request.path, { method: request.method, body: parsed.data });
      toast.success(request.success, { description: "Change recorded in the audit log." });
      onSaved(response.item);
      onClose();
    } catch (err) {
      const matches = duplicateMatchesOf(err);
      if (matches) setDuplicates(matches);
      else if (err instanceof ApiError && err.field && err.status === 400) setFieldErrors({ [err.field]: err.message });
      // An identity number held by another employee: a 409 about one field, shown under it.
      else if (err instanceof ApiError && err.field && err.status === 409) setFieldErrors({ [err.field]: err.message });
      else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return { submitting, fieldErrors, formError, duplicates, save };
}
