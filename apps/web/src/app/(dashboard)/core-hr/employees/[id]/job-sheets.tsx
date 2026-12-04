"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  dottedLineEndSchema,
  dottedLineInputSchema,
  EMPLOYMENT_EVENT_LABELS,
  employmentEventInputSchema,
  JOB_FIELDS,
  EVENT_TYPE_FIELDS,
  RECORDABLE_EVENT_TYPES,
  type EmployeeAsOfResponse,
  type EmployeeDetail,
  type EmployeeListItem,
  type EmployeeOptionsResponse,
  type EmployeeRef,
  type EmploymentEventFormInput,
  type EmploymentEventResponse,
  type JobField,
  type RecordableEventType,
  type ReportingLineItem,
  type ReportingLineResponse,
} from "@hrms/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, ApiError } from "@/lib/api-client";
import { OrgSelect } from "../employee-sheet";
import { Field, SectionSheet } from "../form-parts";
import { ManagerCombobox, type ManagerChoice } from "../manager-combobox";
import { formatCalendarDate } from "./employee-format";

type Errors = Record<string, string>;

/** Zod paths are `changes.departmentId`; the server names the field alone. Both land under the same input. */
const fieldOf = (path: PropertyKey[]): string => String(path.at(-1) ?? "");

const TYPE_HINTS: Record<RecordableEventType, string> = {
  transfer: "A move to another legal entity, branch or department.",
  promotion: "A new designation, with a department or manager change if it comes with one.",
  designation_change: "A new designation that is not a promotion.",
  manager_change: "A new primary reporting manager. Their access to this employee follows from that date.",
  confirmation: "The end of probation. Nothing else on the record changes.",
  exit: "The employee leaves. The record is kept, never deleted.",
  rejoin: "A former employee comes back.",
};

function ReasonField({ value, error, onChange, placeholder }: { value: string; error?: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <Field id="event-reason" label="Reason" hint="Kept with the history. Only people who can change job details read it — not the employee or their manager." error={error}>
      <Textarea id="event-reason" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} rows={2} aria-invalid={Boolean(error)} />
    </Field>
  );
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The job fields as the form holds them: ids as strings ("" = none), the manager with their name for the combobox. */
type Placement = { legalEntityId: string; branchId: string; departmentId: string; designationId: string; manager: ManagerChoice | null };

const placementOf = (item: EmployeeListItem): Placement => ({
  legalEntityId: item.legalEntity.id,
  branchId: item.branch?.id ?? "",
  departmentId: item.department?.id ?? "",
  designationId: item.designation?.id ?? "",
  manager: item.manager,
});

const idsOf = (placement: Placement): Record<JobField, string | null> => ({
  legalEntityId: placement.legalEntityId,
  branchId: placement.branchId || null,
  departmentId: placement.departmentId || null,
  designationId: placement.designationId || null,
  managerId: placement.manager?.id ?? null,
});

/** Copies one job field from `source` into `target` (the manager field is `manager`, not `managerId`). */
const assign = (target: Placement, field: JobField, source: Placement): void => {
  if (field === "managerId") target.manager = source.manager;
  else target[field] = source[field];
};

type LockedDetails ={ lockedPeriod?: { kind: string; periodStart: string; periodEnd: string }; nextOpenDate?: string };

/**
 * "Change job details" (spec 35): a change is an event with an effective date, never an edit of the record. Every field
 * starts at the value in force ON THE CHOSEN DATE (read again whenever the date changes), and only what differs from it is
 * sent — so a back-dated correction to a value the employee has today ("promoted on 1 March, not 1 April") is still a
 * change. A field the user has touched keeps their choice when the date moves. A date up to today applies at once; a
 * later one on its date.
 */
export function ChangeJobSheet({
  employee,
  options,
  today,
  onClose,
  onSaved,
}: {
  employee: EmployeeDetail;
  options: EmployeeOptionsResponse | null;
  /** `YYYY-MM-DD` in the tenant's timezone. */
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [type, setType] = useState<RecordableEventType>("transfer");
  const [effectiveDate, setEffectiveDate] = useState(today);
  // What was in force on `baselineDate` — today's record until the date's values arrive.
  const [baseline, setBaseline] = useState<Placement>(() => placementOf(employee));
  const [baselineDate, setBaselineDate] = useState(today);
  // The form's values and which of them the user has touched, together, so the date's answer can merge into both at once.
  const [form, setForm] = useState<{ values: Placement; touched: ReadonlySet<JobField> }>(() => ({
    values: placementOf(employee),
    touched: new Set(),
  }));
  const { values } = form;
  const [reason, setReason] = useState("");
  const [nextOpen, setNextOpen] = useState(false);
  const [locked, setLocked] = useState<LockedDetails | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const offered = EVENT_TYPE_FIELDS[type];

  // Read the employee as they stood on the chosen date. Fields the user has not touched follow it; touched ones keep
  // the user's choice. A date before joining (404) or a half-typed one keeps the last values. setState only in .then.
  useEffect(() => {
    if (!ISO_DATE.test(effectiveDate)) return;
    let ignore = false;
    apiClient<EmployeeAsOfResponse>(`/api/core-hr/employees/${employee.id}/as-of?date=${effectiveDate}`)
      .then(({ item }) => {
        if (ignore) return;
        const onDate = placementOf(item);
        setBaseline(onDate);
        setBaselineDate(effectiveDate);
        setForm((current) => {
          const next = { ...current.values };
          for (const field of JOB_FIELDS) if (!current.touched.has(field)) assign(next, field, onDate);
          return { ...current, values: next };
        });
      })
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [effectiveDate, employee.id]);

  const entityChoices = useMemo<EmployeeRef[] | undefined>(
    () =>
      options?.legalEntities
        .filter((entity) => entity.active || entity.id === baseline.legalEntityId)
        .map((entity) => ({ id: entity.id, name: entity.active ? entity.name : `${entity.name} (inactive)` })),
    [options, baseline.legalEntityId],
  );
  const branchChoices = useMemo<EmployeeRef[] | undefined>(
    () =>
      options?.branches
        .filter((branch) => branch.legalEntityId === values.legalEntityId && (branch.active || branch.id === baseline.branchId))
        .map((branch) => ({ id: branch.id, name: branch.active ? branch.name : `${branch.name} (inactive)` })),
    [options, values.legalEntityId, baseline.branchId],
  );

  function change(fields: Partial<Placement>, ...names: JobField[]) {
    setForm((current) => ({ values: { ...current.values, ...fields }, touched: new Set([...current.touched, ...names]) }));
  }

  function changeType(next: RecordableEventType) {
    setType(next);
    setErrors({});
  }

  async function submit() {
    setFormError(null);
    // What changes: the offered fields whose value differs from what was in force on the date.
    const chosen = idsOf(values);
    const before = idsOf(baseline);
    const changes = Object.fromEntries(offered.filter((field) => chosen[field] !== before[field]).map((field) => [field, chosen[field]]));
    const raw: EmploymentEventFormInput = { type, effectiveDate, reason, changes, applyFromNextOpenPeriod: nextOpen };
    const parsed = employmentEventInputSchema.safeParse(raw);
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) next[fieldOf(issue.path)] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const response = await apiClient<EmploymentEventResponse>(`/api/core-hr/employees/${employee.id}/events`, {
        method: "POST",
        body: parsed.data,
      });
      const { item, movedFrom } = response;
      toast.success(`${EMPLOYMENT_EVENT_LABELS[item.type]} recorded`, {
        description: movedFrom
          ? `Takes effect on ${formatCalendarDate(item.effectiveDate)}, the first day after the locked ${movedFrom.lockedPeriod.kind} period.`
          : item.applied
            ? "In force now. Change recorded in the audit log."
            : `Takes effect on ${formatCalendarDate(item.effectiveDate)}.`,
      });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field === "effectiveDate" && err.status === 409) {
        setLocked((err.details as LockedDetails | undefined) ?? {});
        setErrors({ effectiveDate: err.message });
      } else if (err instanceof ApiError && err.field && err.status === 400) {
        setErrors({ [err.field]: err.message });
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SectionSheet
      title="Change job details"
      description="Every change takes an effective date and is kept in the history — nothing is overwritten."
      submitting={submitting}
      submitLabel="Record change"
      formError={formError}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field id="event-type" label="What is changing" hint={TYPE_HINTS[type]} error={errors.type}>
        <Select value={type} onValueChange={(next) => changeType(next as RecordableEventType)}>
          <SelectTrigger id="event-type" className="w-full">
            <SelectValue>{(value: RecordableEventType) => EMPLOYMENT_EVENT_LABELS[value]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {RECORDABLE_EVENT_TYPES.map((value) => (
              <SelectItem key={value} value={value}>
                {EMPLOYMENT_EVENT_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field
        id="event-date"
        label="Effective date"
        hint={
          [
            effectiveDate > today ? "A future date: the change applies on that day." : null,
            baselineDate !== today ? `The fields below start from what was in force on ${formatCalendarDate(baselineDate)}.` : null,
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
        error={errors.effectiveDate}
      >
        <Input
          id="event-date"
          type="date"
          value={effectiveDate}
          onChange={(event) => {
            setEffectiveDate(event.target.value);
            setLocked(null);
            setNextOpen(false);
          }}
          aria-invalid={Boolean(errors.effectiveDate)}
        />
      </Field>
      {locked && (
        <label className="flex items-start gap-2 rounded-lg border p-3 text-sm">
          <Checkbox checked={nextOpen} onCheckedChange={(checked) => setNextOpen(checked === true)} className="mt-0.5" />
          <span>
            Apply from the next open period instead
            {locked.nextOpenDate && <span className="text-muted-foreground"> — {formatCalendarDate(locked.nextOpenDate)}</span>}
          </span>
        </label>
      )}

      {offered.includes("legalEntityId") && (
        <Field id="event-entity" label="Legal entity" error={errors.legalEntityId}>
          <OrgSelect id="event-entity" value={values.legalEntityId} items={entityChoices} placeholder="Select a legal entity" invalid={Boolean(errors.legalEntityId)} required onChange={(id) => change({ legalEntityId: id, branchId: "" }, "legalEntityId", "branchId")} />
        </Field>
      )}
      {offered.includes("branchId") && (
        <Field id="event-branch" label="Branch" error={errors.branchId} optional>
          <OrgSelect id="event-branch" value={values.branchId} items={branchChoices} placeholder="— None —" invalid={Boolean(errors.branchId)} onChange={(id) => change({ branchId: id }, "branchId")} />
        </Field>
      )}
      {offered.includes("departmentId") && (
        <Field id="event-dept" label="Department" error={errors.departmentId} optional>
          <OrgSelect id="event-dept" value={values.departmentId} items={options?.departments} placeholder="— None —" invalid={Boolean(errors.departmentId)} onChange={(id) => change({ departmentId: id }, "departmentId")} />
        </Field>
      )}
      {offered.includes("designationId") && (
        <Field id="event-desig" label="Designation" error={errors.designationId} optional>
          <OrgSelect id="event-desig" value={values.designationId} items={options?.designations} placeholder="— None —" invalid={Boolean(errors.designationId)} onChange={(id) => change({ designationId: id }, "designationId")} />
        </Field>
      )}
      {offered.includes("managerId") && (
        <Field id="event-manager" label="Reporting manager" error={errors.managerId} optional>
          <ManagerCombobox id="event-manager" value={values.manager} excludeId={employee.id} invalid={Boolean(errors.managerId)} onChange={(next) => change({ manager: next }, "managerId")} />
        </Field>
      )}

      <ReasonField value={reason} error={errors.reason} onChange={setReason} placeholder="e.g. Annual appraisal, approved by the department head" />
    </SectionSheet>
  );
}

/** Adds a dotted-line manager (EMP-007): shown on the record, with no access to the employee's data. */
export function AddDottedLineSheet({
  employeeId,
  today,
  onClose,
  onSaved,
}: {
  employeeId: string;
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [manager, setManager] = useState<ManagerChoice | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setFormError(null);
    const parsed = dottedLineInputSchema.safeParse({ managerEmployeeId: manager?.id ?? "", effectiveFrom, reason });
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) next[fieldOf(issue.path)] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await apiClient<ReportingLineResponse>(`/api/core-hr/employees/${employeeId}/dotted-lines`, { method: "POST", body: parsed.data });
      toast.success("Dotted-line manager added", { description: "Change recorded in the audit log." });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field && err.status === 400) setErrors({ [err.field]: err.message });
      else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SectionSheet
      title="Add dotted-line manager"
      description="A secondary manager for day-to-day work and feedback. They do not get access to this employee's record."
      submitting={submitting}
      submitLabel="Add"
      formError={formError}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field id="dotted-manager" label="Manager" error={errors.managerEmployeeId}>
        <ManagerCombobox id="dotted-manager" value={manager} excludeId={employeeId} invalid={Boolean(errors.managerEmployeeId)} onChange={setManager} />
      </Field>
      <Field id="dotted-from" label="From" error={errors.effectiveFrom}>
        <Input id="dotted-from" type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} aria-invalid={Boolean(errors.effectiveFrom)} />
      </Field>
      <ReasonField value={reason} error={errors.reason} onChange={setReason} placeholder="e.g. Leads the plant automation project" />
    </SectionSheet>
  );
}

/** Ends a dotted line on a day (the last day it is in force). It can be ended earlier than planned, never extended. */
export function EndDottedLineSheet({
  employeeId,
  line,
  today,
  onClose,
  onSaved,
}: {
  employeeId: string;
  line: ReportingLineItem;
  today: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [effectiveTo, setEffectiveTo] = useState(today < line.effectiveFrom ? line.effectiveFrom : today);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setFormError(null);
    const parsed = dottedLineEndSchema.safeParse({ effectiveTo, reason });
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) next[fieldOf(issue.path)] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await apiClient<ReportingLineResponse>(`/api/core-hr/employees/${employeeId}/dotted-lines/${line.id}/end`, { method: "POST", body: parsed.data });
      toast.success("Dotted line ended", { description: "Change recorded in the audit log." });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field && err.status === 400) setErrors({ [err.field]: err.message });
      else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SectionSheet
      title={`End dotted line to ${line.manager.name}`}
      description={`In force since ${formatCalendarDate(line.effectiveFrom)}.`}
      submitting={submitting}
      submitLabel="End dotted line"
      formError={formError}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field id="dotted-to" label="Last day" error={errors.effectiveTo}>
        <Input id="dotted-to" type="date" value={effectiveTo} onChange={(event) => setEffectiveTo(event.target.value)} aria-invalid={Boolean(errors.effectiveTo)} />
      </Field>
      <ReasonField value={reason} error={errors.reason} onChange={setReason} placeholder="e.g. Project completed" />
    </SectionSheet>
  );
}
