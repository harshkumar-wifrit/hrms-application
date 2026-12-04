"use client";

import { useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { z } from "zod";
import {
  dependentsInputSchema,
  EDUCATION_LEVEL_LABELS,
  EDUCATION_LEVELS,
  educationInputSchema,
  emergencyContactsInputSchema,
  type DependentItem,
  type EducationItem,
  type EducationLevel,
  type EmergencyContactItem,
  type EmployeeDetail,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, SectionSheet } from "../form-parts";
import { useSectionSave, type FieldErrors } from "./use-section-save";

type Keyed<T> = T & { key: number };

type ListSheetProps<TRow, TInput> = {
  title: string;
  description: string;
  itemLabel: string;
  addLabel: string;
  initial: TRow[];
  blank: () => TRow;
  schema: z.ZodType<unknown, TInput>;
  toInput: (rows: TRow[]) => TInput;
  path: string;
  success: string;
  renderRow: (row: TRow, index: number, update: (patch: Partial<TRow>) => void, errors: FieldErrors) => ReactNode;
  onClose: () => void;
  onSaved: (item: EmployeeDetail) => void;
};

/**
 * A section that is a list (education, emergency contacts, dependents): edit rows, add and remove them, and save the
 * whole list at once — what the sheet shows is what is stored. Rows carry a client-only key so React keeps each row's
 * inputs in place while others are removed.
 */
function ListSheet<TRow extends object, TInput>({
  title,
  description,
  itemLabel,
  addLabel,
  initial,
  blank,
  schema,
  toInput,
  path,
  success,
  renderRow,
  onClose,
  onSaved,
}: ListSheetProps<TRow, TInput>) {
  const [rows, setRows] = useState<Keyed<TRow>[]>(() => initial.map((row, index) => ({ ...row, key: index })));
  const [nextKey, setNextKey] = useState(initial.length);
  const { submitting, fieldErrors, formError, save } = useSectionSave({ onSaved, onClose });

  const update = (key: number) => (patch: Partial<TRow>) =>
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  function add() {
    setRows((current) => [...current, { ...blank(), key: nextKey }]);
    setNextKey((key) => key + 1);
  }

  function submit() {
    const plain = rows.map((row) => {
      const copy: Partial<Keyed<TRow>> = { ...row };
      delete copy.key;
      return copy as TRow;
    });
    void save(schema, toInput(plain), { method: "PUT", path, success });
  }

  return (
    <SectionSheet title={title} description={description} submitting={submitting} formError={formError} onSubmit={submit} onClose={onClose}>
      {rows.length === 0 && <p className="text-sm text-muted-foreground">Nothing recorded. Saving an empty list removes every entry.</p>}
      {rows.map((row, index) => (
        <fieldset key={row.key} className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between">
            <legend className="text-sm font-medium">
              {itemLabel} {index + 1}
            </legend>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRows((current) => current.filter((candidate) => candidate.key !== row.key))}
              aria-label={`Remove ${itemLabel.toLowerCase()} ${index + 1}`}
            >
              <Trash2 /> Remove
            </Button>
          </div>
          {renderRow(row, index, update(row.key), fieldErrors)}
        </fieldset>
      ))}
      <Button type="button" variant="outline" onClick={add} className="w-full">
        <Plus /> {addLabel}
      </Button>
    </SectionSheet>
  );
}

const err = (errors: FieldErrors, index: number, key: string): string | undefined => errors[`items.${index}.${key}`];

// ─── Education ──────────────────────────────────────────────────────────────────────────────────

type EducationRow = { level: EducationLevel | ""; institution: string; field: string; yearFrom: string; yearTo: string; grade: string };

const toYear = (value: string): number | null => (value.trim() === "" ? null : Number(value));

export function EducationSheet({
  employeeId,
  items,
  onClose,
  onSaved,
}: {
  employeeId: string;
  items: EducationItem[];
  onClose: () => void;
  onSaved: (item: EmployeeDetail) => void;
}) {
  return (
    <ListSheet<EducationRow, z.input<typeof educationInputSchema>>
      title="Education"
      description="Qualifications, most recent first."
      itemLabel="Qualification"
      addLabel="Add a qualification"
      initial={items.map((item) => ({
        level: item.level,
        institution: item.institution,
        field: item.field ?? "",
        yearFrom: item.yearFrom?.toString() ?? "",
        yearTo: item.yearTo?.toString() ?? "",
        grade: item.grade ?? "",
      }))}
      blank={() => ({ level: "", institution: "", field: "", yearFrom: "", yearTo: "", grade: "" })}
      schema={educationInputSchema}
      toInput={(rows) => ({
        items: rows.map((row) => ({
          level: row.level as EducationLevel,
          institution: row.institution,
          field: row.field,
          yearFrom: toYear(row.yearFrom),
          yearTo: toYear(row.yearTo),
          grade: row.grade,
        })),
      })}
      path={`/api/core-hr/employees/${employeeId}/education`}
      success="Education saved"
      onClose={onClose}
      onSaved={onSaved}
      renderRow={(row, index, update, errors) => (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`edu-level-${index}`} label="Level" error={err(errors, index, "level")}>
              {/* `null`, not undefined, while nothing is chosen: the Select stays controlled from its first render. */}
              <Select value={row.level || null} onValueChange={(next) => update({ level: next as EducationLevel })}>
                <SelectTrigger id={`edu-level-${index}`} className="w-full" aria-invalid={Boolean(err(errors, index, "level"))}>
                  <SelectValue placeholder="Choose a level">{(value: EducationLevel) => EDUCATION_LEVEL_LABELS[value]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {EDUCATION_LEVELS.map((level) => (
                    <SelectItem key={level} value={level}>
                      {EDUCATION_LEVEL_LABELS[level]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id={`edu-grade-${index}`} label="Grade" error={err(errors, index, "grade")} optional>
              <Input id={`edu-grade-${index}`} value={row.grade} onChange={(event) => update({ grade: event.target.value })} />
            </Field>
          </div>
          <Field id={`edu-inst-${index}`} label="Institution" error={err(errors, index, "institution")}>
            <Input id={`edu-inst-${index}`} value={row.institution} onChange={(event) => update({ institution: event.target.value })} aria-invalid={Boolean(err(errors, index, "institution"))} />
          </Field>
          <Field id={`edu-field-${index}`} label="Field of study" error={err(errors, index, "field")} optional>
            <Input id={`edu-field-${index}`} value={row.field} onChange={(event) => update({ field: event.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`edu-from-${index}`} label="From (year)" error={err(errors, index, "yearFrom")} optional>
              <Input id={`edu-from-${index}`} inputMode="numeric" value={row.yearFrom} onChange={(event) => update({ yearFrom: event.target.value })} />
            </Field>
            <Field id={`edu-to-${index}`} label="To (year)" error={err(errors, index, "yearTo")} optional>
              <Input id={`edu-to-${index}`} inputMode="numeric" value={row.yearTo} onChange={(event) => update({ yearTo: event.target.value })} aria-invalid={Boolean(err(errors, index, "yearTo"))} />
            </Field>
          </div>
        </>
      )}
    />
  );
}

// ─── Emergency contacts ─────────────────────────────────────────────────────────────────────────

type ContactRow = { name: string; relationship: string; phone: string };

export function EmergencyContactsSheet({
  employeeId,
  items,
  onClose,
  onSaved,
}: {
  employeeId: string;
  items: EmergencyContactItem[];
  onClose: () => void;
  onSaved: (item: EmployeeDetail) => void;
}) {
  return (
    <ListSheet<ContactRow, z.input<typeof emergencyContactsInputSchema>>
      title="Emergency contacts"
      description="Who to call if something happens at work."
      itemLabel="Contact"
      addLabel="Add a contact"
      initial={items.map((item) => ({ name: item.name, relationship: item.relationship, phone: item.phone ?? "" }))}
      blank={() => ({ name: "", relationship: "", phone: "" })}
      schema={emergencyContactsInputSchema}
      toInput={(rows) => ({ items: rows })}
      path={`/api/core-hr/employees/${employeeId}/emergency-contacts`}
      success="Emergency contacts saved"
      onClose={onClose}
      onSaved={onSaved}
      renderRow={(row, index, update, errors) => (
        <>
          <Field id={`ec-name-${index}`} label="Name" error={err(errors, index, "name")}>
            <Input id={`ec-name-${index}`} value={row.name} onChange={(event) => update({ name: event.target.value })} aria-invalid={Boolean(err(errors, index, "name"))} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`ec-rel-${index}`} label="Relationship" error={err(errors, index, "relationship")}>
              <Input id={`ec-rel-${index}`} value={row.relationship} onChange={(event) => update({ relationship: event.target.value })} aria-invalid={Boolean(err(errors, index, "relationship"))} />
            </Field>
            <Field id={`ec-phone-${index}`} label="Phone" error={err(errors, index, "phone")}>
              <Input id={`ec-phone-${index}`} value={row.phone} onChange={(event) => update({ phone: event.target.value })} placeholder="+91" aria-invalid={Boolean(err(errors, index, "phone"))} />
            </Field>
          </div>
        </>
      )}
    />
  );
}

// ─── Dependents (field:medical) ─────────────────────────────────────────────────────────────────

type DependentRow = { name: string; relationship: string; phone: string; dateOfBirth: string; isMedicalRelevant: boolean };

export function DependentsSheet({
  employeeId,
  items,
  onClose,
  onSaved,
}: {
  employeeId: string;
  items: DependentItem[];
  onClose: () => void;
  onSaved: (item: EmployeeDetail) => void;
}) {
  return (
    <ListSheet<DependentRow, z.input<typeof dependentsInputSchema>>
      title="Dependents"
      description="Family members covered by benefits. Medical-sensitive: only people with medical access see them."
      itemLabel="Dependent"
      addLabel="Add a dependent"
      initial={items.map((item) => ({
        name: item.name,
        relationship: item.relationship,
        phone: item.phone ?? "",
        dateOfBirth: item.dateOfBirth ?? "",
        isMedicalRelevant: item.isMedicalRelevant ?? false,
      }))}
      blank={() => ({ name: "", relationship: "", phone: "", dateOfBirth: "", isMedicalRelevant: false })}
      schema={dependentsInputSchema}
      toInput={(rows) => ({ items: rows })}
      path={`/api/core-hr/employees/${employeeId}/dependents`}
      success="Dependents saved"
      onClose={onClose}
      onSaved={onSaved}
      renderRow={(row, index, update, errors) => (
        <>
          <Field id={`dep-name-${index}`} label="Name" error={err(errors, index, "name")}>
            <Input id={`dep-name-${index}`} value={row.name} onChange={(event) => update({ name: event.target.value })} aria-invalid={Boolean(err(errors, index, "name"))} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field id={`dep-rel-${index}`} label="Relationship" error={err(errors, index, "relationship")}>
              <Input id={`dep-rel-${index}`} value={row.relationship} onChange={(event) => update({ relationship: event.target.value })} aria-invalid={Boolean(err(errors, index, "relationship"))} />
            </Field>
            <Field id={`dep-dob-${index}`} label="Date of birth" error={err(errors, index, "dateOfBirth")} optional>
              <Input id={`dep-dob-${index}`} type="date" value={row.dateOfBirth} onChange={(event) => update({ dateOfBirth: event.target.value })} />
            </Field>
          </div>
          <Field id={`dep-phone-${index}`} label="Phone" error={err(errors, index, "phone")} optional>
            <Input id={`dep-phone-${index}`} value={row.phone} onChange={(event) => update({ phone: event.target.value })} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={row.isMedicalRelevant} onCheckedChange={(checked) => update({ isMedicalRelevant: checked === true })} />
            Covered for medical benefits
          </label>
        </>
      )}
    />
  );
}
