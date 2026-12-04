"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  legalEntityInputSchema,
  MONTH_NAMES,
  type LegalEntityFormInput,
  type LegalEntityItem,
} from "@hrms/shared";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient } from "@/lib/api-client";
import { Field } from "../../settings/field";
import { classifySubmitFailure, OrgUnitDialog } from "./org-unit-dialog";

type FieldName = "name" | "legalName" | "fiscalYearStartMonth";
type FieldErrors = Partial<Record<FieldName, string>>;

const isFieldName = (value: string): value is FieldName =>
  value === "name" || value === "legalName" || value === "fiscalYearStartMonth";

const BASE_PATH = "/api/core-hr/legal-entities";

/** Add (no `item`) or edit (`item`). Three fields, so a Dialog. Mounted fresh each time it opens. */
export function LegalEntityDialog({
  item,
  onClose,
  onSaved,
  onGone,
}: {
  item: LegalEntityItem | null;
  onClose: () => void;
  onSaved: (saved: LegalEntityItem) => void;
  /** The row vanished (404) between load and save — the card re-reads its list. */
  onGone: () => void;
}) {
  const [name, setName] = useState(item?.name ?? "");
  const [legalName, setLegalName] = useState(item?.legalName ?? "");
  // April is the Indian fiscal year; the schema default is the same.
  const [month, setMonth] = useState(item?.fiscalYearStartMonth ?? 4);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const input: LegalEntityFormInput = { name, legalName, fiscalYearStartMonth: month };
    const parsed = legalEntityInputSchema.safeParse(input);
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
        ? await apiClient<{ item: LegalEntityItem }>(`${BASE_PATH}/${item.id}`, { method: "PATCH", body: parsed.data })
        : await apiClient<{ item: LegalEntityItem }>(BASE_PATH, { method: "POST", body: parsed.data });
      toast.success(item ? "Legal entity updated" : "Legal entity added", { description: "Change recorded in the audit log." });
      onSaved(response.item);
      onClose();
    } catch (err) {
      const failure = classifySubmitFailure(err);
      if (failure.kind === "field" && isFieldName(failure.field)) {
        setFieldErrors({ [failure.field]: failure.message });
      } else if (failure.kind === "gone") {
        toast.error("This legal entity no longer exists.");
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
      title={item ? "Edit legal entity" : "Add legal entity"}
      description="A company that employs people. Employees, branches and later payroll registrations hang off it."
      formError={formError}
      isSubmitting={isSubmitting}
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      <Field id="le-name" label="Name" hint="Must be unique within your company." error={fieldErrors.name}>
        <Input
          id="le-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? "le-name-error" : undefined}
          autoFocus
        />
      </Field>
      <Field id="le-legal-name" label="Registered legal name" hint="Optional — as it appears on statutory documents." error={fieldErrors.legalName}>
        <Input
          id="le-legal-name"
          value={legalName}
          onChange={(event) => setLegalName(event.target.value)}
          aria-invalid={Boolean(fieldErrors.legalName)}
          aria-describedby={fieldErrors.legalName ? "le-legal-name-error" : undefined}
        />
      </Field>
      <Field id="le-fy" label="Fiscal year starts in" error={fieldErrors.fiscalYearStartMonth}>
        <Select value={String(month)} onValueChange={(next) => setMonth(Number(next))}>
          <SelectTrigger id="le-fy" className="w-full" aria-invalid={Boolean(fieldErrors.fiscalYearStartMonth)}>
            <SelectValue>{(value: string) => MONTH_NAMES[Number(value) - 1] ?? value}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {MONTH_NAMES.map((label, index) => (
              <SelectItem key={label} value={String(index + 1)}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </OrgUnitDialog>
  );
}
