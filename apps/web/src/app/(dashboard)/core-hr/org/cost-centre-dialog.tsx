"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { costCentreInputSchema, type CostCentreFormInput, type CostCentreItem } from "@hrms/shared";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api-client";
import { Field } from "../../settings/field";
import { classifySubmitFailure, OrgUnitDialog } from "./org-unit-dialog";

type FieldName = "code" | "name";
type FieldErrors = Partial<Record<FieldName, string>>;

const isFieldName = (value: string): value is FieldName => value === "code" || value === "name";

const BASE_PATH = "/api/core-hr/cost-centres";

/** Add (no `item`) or edit (`item`). Two fields. Mounted fresh each time it opens. */
export function CostCentreDialog({
  item,
  onClose,
  onSaved,
  onGone,
}: {
  item: CostCentreItem | null;
  onClose: () => void;
  onSaved: (saved: CostCentreItem) => void;
  onGone: () => void;
}) {
  const [code, setCode] = useState(item?.code ?? "");
  const [name, setName] = useState(item?.name ?? "");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const input: CostCentreFormInput = { code, name };
    const parsed = costCentreInputSchema.safeParse(input);
    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === "string" && isFieldName(key)) errors[key] ??= issue.message;
      }
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = item
        ? await apiClient<{ item: CostCentreItem }>(`${BASE_PATH}/${item.id}`, { method: "PATCH", body: parsed.data })
        : await apiClient<{ item: CostCentreItem }>(BASE_PATH, { method: "POST", body: parsed.data });
      toast.success(item ? "Cost centre updated" : "Cost centre added", { description: "Change recorded in the audit log." });
      onSaved(response.item);
      onClose();
    } catch (err) {
      const failure = classifySubmitFailure(err);
      if (failure.kind === "field" && isFieldName(failure.field)) {
        setFieldErrors({ [failure.field]: failure.message });
      } else if (failure.kind === "gone") {
        toast.error("This cost centre no longer exists.");
        onGone();
        onClose();
      } else {
        setFormError(failure.kind === "form" ? failure.message : "Check the form and try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <OrgUnitDialog
      title={item ? "Edit cost centre" : "Add cost centre"}
      description="Used to group employees for cost reporting."
      formError={formError}
      isSubmitting={isSubmitting}
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      <Field id="cc-code" label="Code" hint="Must be unique within your company." error={fieldErrors.code}>
        <Input
          id="cc-code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          aria-invalid={Boolean(fieldErrors.code)}
          aria-describedby={fieldErrors.code ? "cc-code-error" : undefined}
          className="font-mono"
          autoFocus
        />
      </Field>
      <Field id="cc-name" label="Name" error={fieldErrors.name}>
        <Input
          id="cc-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? "cc-name-error" : undefined}
        />
      </Field>
    </OrgUnitDialog>
  );
}
