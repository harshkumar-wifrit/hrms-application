"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  employeeInputSchema,
  EmployeeStatus,
  type DuplicateMatch,
  type EmployeeCodePreview,
  type EmployeeInput,
  type EmployeeListItem,
  type EmployeeOptionsResponse,
  type EmployeeRef,
  type EmployeeResponse,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { apiClient, ApiError } from "@/lib/api-client";
import { DuplicateWarning, duplicateMatchesOf, Field, FormError } from "./form-parts";
import { ManagerCombobox, type ManagerChoice } from "./manager-combobox";

type FieldName = keyof EmployeeInput;
type FieldErrors = Partial<Record<FieldName, string>>;

const FIELD_NAMES: readonly FieldName[] = [
  "code",
  "name",
  "email",
  "phone",
  "joinedAt",
  "departmentId",
  "designationId",
  "legalEntityId",
  "branchId",
  "costCentreId",
  "managerId",
  "status",
  "duplicateReason",
];

const NONE = "none";

const isFieldName = (value: string | undefined): value is FieldName => FIELD_NAMES.some((name) => name === value);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function OrgSelect({
  id,
  value,
  items,
  placeholder,
  invalid,
  required = false,
  onChange,
}: {
  id: string;
  value: string;
  items: EmployeeRef[] | undefined;
  placeholder: string;
  invalid: boolean;
  /** No "none" choice: the value must be one of the items. */
  required?: boolean;
  onChange: (id: string) => void;
}) {
  return (
    <Select value={value || NONE} onValueChange={(next) => onChange(next === NONE ? "" : String(next))} disabled={!items}>
      <SelectTrigger id={id} className="w-full" aria-invalid={invalid}>
        <SelectValue>
          {(selected: string) => items?.find((item) => item.id === selected)?.name ?? placeholder}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {!required && <SelectItem value={NONE}>{placeholder}</SelectItem>}
        {items?.map((item) => (
          <SelectItem key={item.id} value={item.id}>
            {item.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Add (no `employee`) or edit (`employee`) form. Mounted fresh each time it opens, so its state always
 * starts from the props. Validated with the same Zod schema the API uses; the server stays the
 * authority (duplicate code, manager loops) and reports those back as field errors.
 */
export function EmployeeSheet({
  employee,
  options,
  onClose,
  onSaved,
}: {
  employee: EmployeeListItem | null;
  options: EmployeeOptionsResponse | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(employee?.name ?? "");
  const [code, setCode] = useState(employee?.code ?? "");
  const [joinedAt, setJoinedAt] = useState(employee?.joinedAt ?? "");
  const [email, setEmail] = useState(employee?.email ?? "");
  const [phone, setPhone] = useState(employee?.phone ?? "");
  const [departmentId, setDepartmentId] = useState(employee?.department?.id ?? "");
  const [designationId, setDesignationId] = useState(employee?.designation?.id ?? "");
  // Empty until the user picks one; for a new employee a tenant with a single active entity gets it below.
  const [pickedEntityId, setPickedEntityId] = useState(employee?.legalEntity.id ?? "");
  const [branchId, setBranchId] = useState(employee?.branch?.id ?? "");
  const [costCentreId, setCostCentreId] = useState(employee?.costCentre?.id ?? "");
  const [manager, setManager] = useState<ManagerChoice | null>(employee?.manager ?? null);
  const [status, setStatus] = useState<EmployeeStatus>(employee?.status ?? EmployeeStatus.Active);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Set once the server suspects a duplicate (EMP-006); saving again then sends the acknowledgement and the reason.
  const [duplicates, setDuplicates] = useState<DuplicateMatch[] | null>(null);
  const [duplicateReason, setDuplicateReason] = useState("");
  const [codePreview, setCodePreview] = useState<EmployeeCodePreview | null>(null);

  // What can be chosen: active units, plus whatever this employee is already on (an edit must be able to
  // show it, and keep it, even after the unit was deactivated).
  const entityChoices = useMemo<EmployeeRef[] | undefined>(() => {
    if (!options) return undefined;
    return options.legalEntities
      .filter((entity) => entity.active || entity.id === employee?.legalEntity.id)
      .map((entity) => ({ id: entity.id, name: entity.active ? entity.name : `${entity.name} (inactive)` }));
  }, [options, employee]);

  const soleEntityId = !employee && entityChoices?.length === 1 ? entityChoices[0]!.id : "";
  const legalEntityId = pickedEntityId || soleEntityId;

  const branchChoices = useMemo<EmployeeRef[] | undefined>(() => {
    if (!options) return undefined;
    return options.branches
      .filter((branch) => branch.legalEntityId === legalEntityId && (branch.active || branch.id === employee?.branch?.id))
      .map((branch) => ({ id: branch.id, name: branch.active ? branch.name : `${branch.name} (inactive)` }));
  }, [options, legalEntityId, employee]);

  const costCentreChoices = useMemo<EmployeeRef[] | undefined>(() => {
    if (!options) return undefined;
    return options.costCentres
      .filter((centre) => centre.active || centre.id === employee?.costCentre?.id)
      .map((centre) => ({ id: centre.id, name: `${centre.code} · ${centre.name}${centre.active ? "" : " (inactive)"}` }));
  }, [options, employee]);

  // The employee ID format can differ per entity, branch and joining date (spec 34): ask what a code here looks like and
  // whether one may be typed. Every setState runs in .then, never synchronously in the effect body.
  useEffect(() => {
    if (!legalEntityId || !ISO_DATE.test(joinedAt)) return;
    let ignore = false;
    const query = new URLSearchParams({ legalEntityId, joinedAt, ...(branchId ? { branchId } : {}) });
    apiClient<EmployeeCodePreview>(`/api/core-hr/employees/code-preview?${query}`)
      .then((preview) => {
        if (!ignore) setCodePreview(preview);
      })
      // The field stays typeable; the server still decides on save.
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [legalEntityId, branchId, joinedAt]);

  // An existing code is kept unless it is changed; a new one is generated when left empty — unless typing is all that's allowed.
  const codeLocked = codePreview !== null && !codePreview.manualAllowed;
  const codeHint = employee
    ? codeLocked
      ? "Set by your company's employee ID format."
      : undefined
    : codeLocked
      ? `Generated from your employee ID format — next is ${codePreview.nextCode}.`
      : codePreview
        ? `Leave empty to take ${codePreview.nextCode}.`
        : "Leave empty to generate one.";

  // A branch belongs to one legal entity, so picking another entity clears the branch.
  function handleEntityChange(next: string) {
    setPickedEntityId(next);
    setBranchId("");
    // Both errors were about the previous choice (a missing entity, or a branch that belonged to another one).
    setFieldErrors((current) => ({ ...current, legalEntityId: undefined, branchId: undefined }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = employeeInputSchema.safeParse({
      // A new employee under a format that forbids typed codes takes the generated one.
      code: codeLocked && !employee ? null : code,
      name,
      email,
      phone,
      joinedAt,
      departmentId,
      designationId,
      legalEntityId,
      branchId,
      costCentreId,
      managerId: manager?.id ?? null,
      status,
      ...(duplicates ? { acknowledgeDuplicate: true, duplicateReason } : {}),
    });

    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === "string" && isFieldName(key)) errors[key] ??= issue.message;
      }
      setFieldErrors(errors);
      if (Object.keys(errors).length === 0) setFormError(parsed.error.issues[0]?.message ?? "Check the form and try again.");
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      if (employee) {
        await apiClient<EmployeeResponse>(`/api/core-hr/employees/${employee.id}`, { method: "PATCH", body: parsed.data });
      } else {
        await apiClient<EmployeeResponse>("/api/core-hr/employees", { method: "POST", body: parsed.data });
      }
      toast.success(employee ? "Employee updated" : "Employee added", {
        description: "Change recorded in the audit log.",
      });
      onSaved();
      onClose();
    } catch (err) {
      const matches = duplicateMatchesOf(err);
      if (matches) {
        setDuplicates(matches);
      } else if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && isFieldName(err.field)) {
        setFieldErrors({ [err.field]: err.message });
      } else if (err instanceof ApiError && err.status === 404) {
        // Gone (or no longer visible) since the list loaded — refresh it rather than leave a dead form open.
        toast.error("This employee no longer exists.");
        onSaved();
        onClose();
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex flex-col overflow-y-auto">
        <form onSubmit={handleSubmit} className="flex h-full flex-col" noValidate>
          <SheetHeader>
            <SheetTitle>{employee ? "Edit employee" : "Add employee"}</SheetTitle>
            <SheetDescription>
              {employee
                ? "Employees are never deleted — record an exit under Change job details when someone leaves."
                : "Employees are never deleted — their history starts with this join."}
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-6 overflow-y-auto px-4">
            <fieldset className="space-y-4">
              <legend className="mb-3 text-sm font-medium text-muted-foreground">Personal</legend>
              <Field id="emp-name" label="Full name" error={fieldErrors.name}>
                <Input
                  id="emp-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={Boolean(fieldErrors.name)}
                  aria-describedby={fieldErrors.name ? "emp-name-error" : undefined}
                  autoFocus
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field id="emp-code" label="Employee code" hint={codeHint} error={fieldErrors.code} optional={!employee && !codeLocked}>
                  <Input
                    id="emp-code"
                    value={codeLocked && !employee ? "" : code}
                    onChange={(event) => setCode(event.target.value)}
                    readOnly={codeLocked}
                    placeholder={!employee && codePreview ? codePreview.nextCode : undefined}
                    aria-invalid={Boolean(fieldErrors.code)}
                    aria-describedby={fieldErrors.code ? "emp-code-error" : undefined}
                    className="font-mono"
                  />
                </Field>
                <Field id="emp-joined" label="Date of joining" error={fieldErrors.joinedAt}>
                  <Input
                    id="emp-joined"
                    type="date"
                    value={joinedAt}
                    onChange={(event) => setJoinedAt(event.target.value)}
                    aria-invalid={Boolean(fieldErrors.joinedAt)}
                    aria-describedby={fieldErrors.joinedAt ? "emp-joined-error" : undefined}
                  />
                </Field>
              </div>
              <Field
                id="emp-email"
                label="Work email"
                hint="Leave blank for staff who only use the biometric device."
                error={fieldErrors.email}
                optional
              >
                <Input
                  id="emp-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? "emp-email-error" : undefined}
                />
              </Field>
              <Field id="emp-phone" label="Mobile" error={fieldErrors.phone} optional>
                <Input
                  id="emp-phone"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  placeholder="+91"
                  aria-invalid={Boolean(fieldErrors.phone)}
                  aria-describedby={fieldErrors.phone ? "emp-phone-error" : undefined}
                />
              </Field>
            </fieldset>

            {employee ? (
              // Spec 35: the placement and the status are the employment history's, changed with an effective date —
              // this form sends them back as they are. Only the cost centre is edited here.
              <fieldset className="space-y-4">
                <legend className="mb-3 text-sm font-medium text-muted-foreground">Job</legend>
                <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
                  Legal entity, branch, department, designation, manager and status change with an effective date. Use{" "}
                  <span className="font-medium text-foreground">Change job details</span> on the employee&apos;s Job tab.
                </p>
                <Field id="emp-cc" label="Cost centre" error={fieldErrors.costCentreId} optional>
                  <OrgSelect
                    id="emp-cc"
                    value={costCentreId}
                    items={costCentreChoices}
                    placeholder="— None —"
                    invalid={Boolean(fieldErrors.costCentreId)}
                    onChange={setCostCentreId}
                  />
                </Field>
              </fieldset>
            ) : (
            <fieldset className="space-y-4">
              <legend className="mb-3 text-sm font-medium text-muted-foreground">Job</legend>
              <Field id="emp-entity" label="Legal entity" error={fieldErrors.legalEntityId}>
                <OrgSelect
                  id="emp-entity"
                  value={legalEntityId}
                  items={entityChoices}
                  placeholder="Select a legal entity"
                  invalid={Boolean(fieldErrors.legalEntityId)}
                  required
                  onChange={handleEntityChange}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field
                  id="emp-branch"
                  label="Branch"
                  hint={legalEntityId && branchChoices?.length === 0 ? "This entity has no branches yet." : undefined}
                  error={fieldErrors.branchId}
                  optional
                >
                  <OrgSelect
                    id="emp-branch"
                    value={branchId}
                    items={legalEntityId ? branchChoices : []}
                    placeholder="— None —"
                    invalid={Boolean(fieldErrors.branchId)}
                    onChange={setBranchId}
                  />
                </Field>
                <Field id="emp-cc" label="Cost centre" error={fieldErrors.costCentreId} optional>
                  <OrgSelect
                    id="emp-cc"
                    value={costCentreId}
                    items={costCentreChoices}
                    placeholder="— None —"
                    invalid={Boolean(fieldErrors.costCentreId)}
                    onChange={setCostCentreId}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field id="emp-dept" label="Department" error={fieldErrors.departmentId} optional>
                  <OrgSelect
                    id="emp-dept"
                    value={departmentId}
                    items={options?.departments}
                    placeholder="— None —"
                    invalid={Boolean(fieldErrors.departmentId)}
                    onChange={setDepartmentId}
                  />
                </Field>
                <Field id="emp-desig" label="Designation" error={fieldErrors.designationId} optional>
                  <OrgSelect
                    id="emp-desig"
                    value={designationId}
                    items={options?.designations}
                    placeholder="— None —"
                    invalid={Boolean(fieldErrors.designationId)}
                    onChange={setDesignationId}
                  />
                </Field>
              </div>
              <Field id="emp-manager" label="Reporting manager" error={fieldErrors.managerId} optional>
                <ManagerCombobox
                  id="emp-manager"
                  value={manager}
                  invalid={Boolean(fieldErrors.managerId)}
                  onChange={setManager}
                />
              </Field>
              <Field id="emp-status" label="Status" error={fieldErrors.status}>
                <Select value={status} onValueChange={(next) => setStatus(next as EmployeeStatus)}>
                  <SelectTrigger id="emp-status" className="w-full">
                    <SelectValue>{(value: EmployeeStatus) => (value === EmployeeStatus.Active ? "Active" : "Exited")}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={EmployeeStatus.Active}>Active</SelectItem>
                    <SelectItem value={EmployeeStatus.Exited}>Exited</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </fieldset>
            )}

            {duplicates && (
              <DuplicateWarning
                matches={duplicates}
                reason={duplicateReason}
                error={fieldErrors.duplicateReason}
                onReasonChange={setDuplicateReason}
              />
            )}
            <FormError message={formError} />
          </div>

          <SheetFooter className="flex-row justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : duplicates ? "Save anyway" : "Save employee"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
