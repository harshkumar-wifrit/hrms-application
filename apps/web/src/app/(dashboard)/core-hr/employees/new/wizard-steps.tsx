"use client";

import type { ReactNode } from "react";
import {
  ACCOUNT_TYPE_LABELS,
  ACCOUNT_TYPES,
  EmployeeStatus,
  GENDER_LABELS,
  GENDERS,
  MARITAL_STATUS_LABELS,
  MARITAL_STATUSES,
  type EmployeeCodePreview,
  type EmployeeOptionsResponse,
} from "@hrms/shared";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ManagerCombobox, type ManagerChoice } from "../manager-combobox";
import { Field } from "../form-parts";
import { OrgSelect } from "../employee-sheet";
import { AddressFields, ChoiceSelect, type AddressForm } from "../[id]/personal-sheet";
import type { FieldErrors } from "../[id]/use-section-save";
import { DetailList, DetailRow, Dash } from "../[id]/detail-list";
import { formatCalendarDate } from "../[id]/employee-format";
import {
  bankStarted,
  maskLast,
  type AddressDraft,
  type WizardErrors,
  type WizardForm,
} from "./wizard-model";

/** What the signed-in user may enter. Sensitive sections are disabled, not hidden, so the user knows why. */
export type WizardAccess = { bank: boolean; statutory: boolean; medical: boolean };

export type StepProps = {
  form: WizardForm;
  errors: WizardErrors;
  update: <K extends keyof WizardForm>(key: K, value: WizardForm[K]) => void;
  updateAddress: (which: "permanent" | "current", next: AddressDraft) => void;
};

export type OrgChoices = {
  options: EmployeeOptionsResponse | null;
  entityChoices: { id: string; name: string }[] | undefined;
  branchChoices: { id: string; name: string }[] | undefined;
  costCentreChoices: { id: string; name: string }[] | undefined;
  codePreview: EmployeeCodePreview | null;
  codeLocked: boolean;
  onEntityChange: (id: string) => void;
};

const errorOf = (errors: WizardErrors, key: keyof WizardErrors): string | undefined => errors[key];

/** The address errors the shared AddressFields expects, keyed `currentAddress.line1`, from the wizard's `current.line1`. */
const addressErrorsFor = (errors: WizardErrors, which: "permanent" | "current"): FieldErrors => {
  const mapped: FieldErrors = {};
  const prefix = which === "current" ? "currentAddress" : "permanentAddress";
  for (const key of ["line1", "line2", "city", "state", "postalCode", "country"] as const) {
    const message = errors[`${which}.${key}`];
    if (message) mapped[`${prefix}.${key}`] = message;
  }
  return mapped;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="space-y-4">
      <legend className="mb-3 text-sm font-medium text-muted-foreground">{title}</legend>
      {children}
    </fieldset>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">{children}</p>;
}

export function BasicDetailsStep({ form, errors, update, org, access }: StepProps & { org: OrgChoices; access: WizardAccess }) {
  const sole = org.entityChoices?.length === 1;
  const codeHint = org.codeLocked
    ? `Generated from your employee ID format — next is ${org.codePreview?.nextCode}.`
    : org.codePreview
      ? `Leave empty to take ${org.codePreview.nextCode}.`
      : "Leave empty to generate one.";
  return (
    <div className="space-y-6">
      <Section title="Identity">
        <Field id="w-name" label="Employee name" error={errorOf(errors, "name")}>
          <Input id="w-name" value={form.name} onChange={(event) => update("name", event.target.value)} aria-invalid={Boolean(errorOf(errors, "name"))} autoFocus />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-code" label="Employee ID" hint={codeHint} error={errorOf(errors, "employeeCode")} optional={!org.codeLocked}>
            <Input
              id="w-code"
              value={org.codeLocked ? "" : form.employeeCode}
              onChange={(event) => update("employeeCode", event.target.value)}
              readOnly={org.codeLocked}
              placeholder={org.codePreview?.nextCode}
              className="font-mono"
              aria-invalid={Boolean(errorOf(errors, "employeeCode"))}
            />
          </Field>
          <Field id="w-joined" label="Date of joining" error={errorOf(errors, "joinedAt")}>
            <Input id="w-joined" type="date" value={form.joinedAt} onChange={(event) => update("joinedAt", event.target.value)} aria-invalid={Boolean(errorOf(errors, "joinedAt"))} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-email" label="Work email" hint="Leave blank for staff who only use the biometric device." error={errorOf(errors, "workEmail")} optional>
            <Input id="w-email" type="email" value={form.workEmail} onChange={(event) => update("workEmail", event.target.value)} aria-invalid={Boolean(errorOf(errors, "workEmail"))} />
          </Field>
          <Field id="w-mobile" label="Mobile number" error={errorOf(errors, "mobile")} optional>
            <Input id="w-mobile" value={form.mobile} onChange={(event) => update("mobile", event.target.value)} placeholder="+91" aria-invalid={Boolean(errorOf(errors, "mobile"))} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-gender" label="Gender" optional>
            <ChoiceSelect id="w-gender" value={form.gender as (typeof GENDERS)[number] | ""} choices={GENDERS} labels={GENDER_LABELS} onChange={(value) => update("gender", value)} />
          </Field>
          <Field id="w-uan" label="UAN number" error={errorOf(errors, "uan")} hint={access.statutory ? "Twelve digits, if the employee has one." : "Your role cannot enter UAN."} optional>
            <Input id="w-uan" inputMode="numeric" value={form.uan} onChange={(event) => update("uan", event.target.value)} disabled={!access.statutory} aria-invalid={Boolean(errorOf(errors, "uan"))} />
          </Field>
        </div>
      </Section>

      <Section title="Job">
        <Field id="w-entity" label="Legal entity" error={errorOf(errors, "legalEntityId")}>
          <OrgSelect
            id="w-entity"
            value={form.legalEntityId}
            items={org.entityChoices}
            placeholder="Select a legal entity"
            invalid={Boolean(errorOf(errors, "legalEntityId"))}
            required
            onChange={org.onEntityChange}
          />
          {sole && <span className="sr-only">Only one legal entity is set up.</span>}
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            id="w-branch"
            label="Work location (branch)"
            hint={form.legalEntityId && org.branchChoices?.length === 0 ? "This entity has no branches yet." : undefined}
            error={errorOf(errors, "branchId")}
            optional
          >
            <OrgSelect
              id="w-branch"
              value={form.branchId}
              items={form.legalEntityId ? org.branchChoices : []}
              placeholder="— None —"
              invalid={Boolean(errorOf(errors, "branchId"))}
              onChange={(id) => update("branchId", id)}
            />
          </Field>
          <Field id="w-cc" label="Cost centre" error={errorOf(errors, "costCentreId")} optional>
            <OrgSelect id="w-cc" value={form.costCentreId} items={org.costCentreChoices} placeholder="— None —" invalid={Boolean(errorOf(errors, "costCentreId"))} onChange={(id) => update("costCentreId", id)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-dept" label="Department" error={errorOf(errors, "departmentId")} optional>
            <OrgSelect id="w-dept" value={form.departmentId} items={org.options?.departments} placeholder="— None —" invalid={Boolean(errorOf(errors, "departmentId"))} onChange={(id) => update("departmentId", id)} />
          </Field>
          <Field id="w-desig" label="Designation" error={errorOf(errors, "designationId")} optional>
            <OrgSelect id="w-desig" value={form.designationId} items={org.options?.designations} placeholder="— None —" invalid={Boolean(errorOf(errors, "designationId"))} onChange={(id) => update("designationId", id)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-manager" label="Reporting manager" error={errorOf(errors, "manager")} optional>
            <ManagerCombobox id="w-manager" value={form.manager} invalid={Boolean(errorOf(errors, "manager"))} onChange={(manager: ManagerChoice | null) => update("manager", manager)} />
          </Field>
          <Field id="w-status" label="Employment status" error={errorOf(errors, "status")}>
            <Select value={form.status} onValueChange={(next) => update("status", next as EmployeeStatus)}>
              <SelectTrigger id="w-status" className="w-full">
                <SelectValue>{(value: EmployeeStatus) => (value === EmployeeStatus.Active ? "Active" : "Exited")}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EmployeeStatus.Active}>Active</SelectItem>
                <SelectItem value={EmployeeStatus.Exited}>Exited</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </div>
      </Section>
    </div>
  );
}

export function SalaryStep() {
  return (
    <div className="space-y-4">
      <Notice>Salary structure will be configured when the Payroll module is available.</Notice>
      <p className="text-sm text-muted-foreground">Nothing is recorded here, and this step does not block saving the employee.</p>
    </div>
  );
}

export function PersonalStep({ form, errors, update, updateAddress, access }: StepProps & { access: WizardAccess }) {
  const sameAsPermanent = form.sameAsPermanent;
  return (
    <div className="space-y-6">
      <Section title="Family & identity">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-father" label="Father's name" error={errorOf(errors, "fatherName")} optional>
            <Input id="w-father" value={form.fatherName} onChange={(event) => update("fatherName", event.target.value)} aria-invalid={Boolean(errorOf(errors, "fatherName"))} />
          </Field>
          <Field id="w-dob" label="Date of birth" error={errorOf(errors, "dateOfBirth")} optional>
            <Input id="w-dob" type="date" value={form.dateOfBirth} onChange={(event) => update("dateOfBirth", event.target.value)} aria-invalid={Boolean(errorOf(errors, "dateOfBirth"))} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-pan" label="PAN" hint={access.statutory ? "Ten characters, like ABCDE1234F." : undefined} error={errorOf(errors, "pan")} optional>
            <Input
              id="w-pan"
              value={form.pan}
              onChange={(event) => update("pan", event.target.value.toUpperCase())}
              disabled={!access.statutory}
              className="font-mono"
              aria-invalid={Boolean(errorOf(errors, "pan"))}
            />
          </Field>
          <Field id="w-marital" label="Marital status" optional>
            <ChoiceSelect id="w-marital" value={form.maritalStatus as (typeof MARITAL_STATUSES)[number] | ""} choices={MARITAL_STATUSES} labels={MARITAL_STATUS_LABELS} onChange={(value) => update("maritalStatus", value)} />
          </Field>
        </div>
        {!access.statutory && <Notice>Your role cannot enter PAN or UAN. Someone with identity-number access can add them after saving.</Notice>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="w-personal-email" label="Personal email" error={errorOf(errors, "personalEmail")} optional>
            <Input id="w-personal-email" type="email" value={form.personalEmail} onChange={(event) => update("personalEmail", event.target.value)} aria-invalid={Boolean(errorOf(errors, "personalEmail"))} />
          </Field>
          <Field id="w-nationality" label="Nationality" error={errorOf(errors, "nationality")} optional>
            <Input id="w-nationality" value={form.nationality} onChange={(event) => update("nationality", event.target.value)} aria-invalid={Boolean(errorOf(errors, "nationality"))} />
          </Field>
        </div>
        <Field id="w-disability" label="Disability status" hint={access.medical ? "Protected information: shown only to people with medical-record access." : undefined} error={errorOf(errors, "disabilityStatus")} optional>
          <Input id="w-disability" value={form.disabilityStatus} onChange={(event) => update("disabilityStatus", event.target.value)} disabled={!access.medical} aria-invalid={Boolean(errorOf(errors, "disabilityStatus"))} />
        </Field>
        {!access.medical && <Notice>Your role cannot record disability status.</Notice>}
      </Section>

      <Section title="Permanent address">
        <AddressFields prefix="permanentAddress" value={form.permanent as AddressForm} errors={addressErrorsFor(errors, "permanent")} onChange={(next) => updateAddress("permanent", next)} />
      </Section>

      <Section title="Current address">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-primary" checked={sameAsPermanent} onChange={(event) => update("sameAsPermanent", event.target.checked)} />
          Same as permanent address
        </label>
        {sameAsPermanent ? (
          <p className="text-sm text-muted-foreground">The current address will be the same as the permanent address above.</p>
        ) : (
          <AddressFields prefix="currentAddress" value={form.current as AddressForm} errors={addressErrorsFor(errors, "current")} onChange={(next) => updateAddress("current", next)} />
        )}
      </Section>
    </div>
  );
}

export function PaymentStep({ form, errors, update, access, employeeId }: StepProps & { access: WizardAccess; employeeId: string }) {
  const started = bankStarted(form);
  const disabled = !access.bank;
  const input = (id: keyof WizardForm, label: string, extra: { optional?: boolean; hint?: string; mono?: boolean; type?: string } = {}) => (
    <Field id={`w-${id}`} label={label} error={errorOf(errors, id as keyof WizardErrors)} optional={extra.optional} hint={extra.hint}>
      <Input
        id={`w-${id}`}
        type={extra.type}
        value={String(form[id] ?? "")}
        onChange={(event) => update(id, event.target.value as WizardForm[typeof id])}
        disabled={disabled}
        className={extra.mono ? "font-mono" : undefined}
        aria-invalid={Boolean(errorOf(errors, id as keyof WizardErrors))}
      />
    </Field>
  );
  return (
    <div className="space-y-6">
      {disabled && <Notice>Your role cannot enter bank details. Someone with bank access can add them after saving.</Notice>}
      <Field id="w-emp-id" label="Employee ID" hint="Set in Basic details and read-only here.">
        <Input id="w-emp-id" value={employeeId} readOnly className="font-mono" />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {input("holderName", "Account holder name", { optional: !started })}
        {input("bankName", "Bank name", { optional: !started })}
        {input("bankBranch", "Bank branch", { optional: true })}
        {input("bankBranchAddress", "Bank branch address", { optional: true })}
        {input("accountNumber", "Account number", { optional: !started, mono: true })}
        {input("ifsc", "IFSC code", { optional: !started, mono: true })}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field id="w-accountType" label="Account type" optional>
          <ChoiceSelect id="w-accountType" value={form.accountType as (typeof ACCOUNT_TYPES)[number] | ""} choices={ACCOUNT_TYPES} labels={ACCOUNT_TYPE_LABELS} onChange={(value) => update("accountType", value)} />
        </Field>
        {input("effectiveFrom", "Salary to start to this account on", { type: "date", optional: true, hint: "Leave empty to use the joining date." })}
      </div>
      <Notice>
        Bank details are optional. Once you start filling them in, the account holder, bank name, account number and IFSC code are all required.
      </Notice>
    </div>
  );
}

export function PreviewStep({ form, org, access, onEdit }: { form: WizardForm; org: OrgChoices; access: WizardAccess; onEdit: (step: 1 | 3 | 4) => void }) {
  const entityName = org.options?.legalEntities.find((entity) => entity.id === form.legalEntityId)?.name ?? "—";
  const branchName = org.options?.branches.find((branch) => branch.id === form.branchId)?.name ?? null;
  const departmentName = org.options?.departments.find((item) => item.id === form.departmentId)?.name ?? null;
  const designationName = org.options?.designations.find((item) => item.id === form.designationId)?.name ?? null;
  const costCentre = org.options?.costCentres.find((item) => item.id === form.costCentreId);
  const employeeId = form.employeeCode.trim() || org.codePreview?.nextCode || "Generated on save";
  const started = bankStarted(form);

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">Check everything below. PAN, UAN and account numbers are masked here; they are stored encrypted or masked on the record.</p>

      <PreviewSection title="Basic details" onEdit={() => onEdit(1)}>
        <DetailRow label="Employee name">{form.name || <Dash />}</DetailRow>
        <DetailRow label="Employee ID">{employeeId}</DetailRow>
        <DetailRow label="Date of joining">{form.joinedAt ? formatCalendarDate(form.joinedAt) : <Dash />}</DetailRow>
        <DetailRow label="Work email">{form.workEmail || <Dash />}</DetailRow>
        <DetailRow label="Mobile">{form.mobile || <Dash />}</DetailRow>
        <DetailRow label="Gender">{form.gender ? GENDER_LABELS[form.gender as (typeof GENDERS)[number]] : <Dash />}</DetailRow>
        <DetailRow label="UAN">{form.uan ? maskLast(form.uan) : <Dash />}</DetailRow>
        <DetailRow label="Legal entity">{entityName}</DetailRow>
        <DetailRow label="Work location">{branchName ?? <Dash />}</DetailRow>
        <DetailRow label="Department">{departmentName ?? <Dash />}</DetailRow>
        <DetailRow label="Designation">{designationName ?? <Dash />}</DetailRow>
        <DetailRow label="Reporting manager">{form.manager?.name ?? <Dash />}</DetailRow>
        <DetailRow label="Cost centre">{costCentre ? `${costCentre.code} · ${costCentre.name}` : <Dash />}</DetailRow>
        <DetailRow label="Status">{form.status === EmployeeStatus.Active ? "Active" : "Exited"}</DetailRow>
      </PreviewSection>

      <PreviewSection title="Salary details" onEdit={undefined}>
        <p className="text-sm text-muted-foreground">Salary structure will be configured when the Payroll module is available.</p>
      </PreviewSection>

      <PreviewSection title="Personal details" onEdit={() => onEdit(3)}>
        <DetailRow label="Father's name">{form.fatherName || <Dash />}</DetailRow>
        <DetailRow label="Date of birth">{form.dateOfBirth ? formatCalendarDate(form.dateOfBirth) : <Dash />}</DetailRow>
        <DetailRow label="PAN">{form.pan ? maskLast(form.pan) : <Dash />}</DetailRow>
        <DetailRow label="Personal email">{form.personalEmail || <Dash />}</DetailRow>
        <DetailRow label="Disability status">{form.disabilityStatus ? "Recorded (protected)" : <Dash />}</DetailRow>
        <DetailRow label="Marital status">{form.maritalStatus ? MARITAL_STATUS_LABELS[form.maritalStatus as (typeof MARITAL_STATUSES)[number]] : <Dash />}</DetailRow>
        <DetailRow label="Nationality">{form.nationality || <Dash />}</DetailRow>
        <DetailRow label="Permanent address">{formatDraft(form.permanent)}</DetailRow>
        <DetailRow label="Current address">
          {form.sameAsPermanent ? "Same as permanent address" : formatDraft(form.current)}
        </DetailRow>
      </PreviewSection>

      <PreviewSection title="Payment information" onEdit={() => onEdit(4)}>
        {started ? (
          <>
            <DetailRow label="Account holder">{form.holderName || <Dash />}</DetailRow>
            <DetailRow label="Bank name">{form.bankName || <Dash />}</DetailRow>
            <DetailRow label="Bank branch">{form.bankBranch || <Dash />}</DetailRow>
            <DetailRow label="Branch address">{form.bankBranchAddress || <Dash />}</DetailRow>
            <DetailRow label="Account number">{form.accountNumber ? maskLast(form.accountNumber) : <Dash />}</DetailRow>
            <DetailRow label="IFSC">{form.ifsc || <Dash />}</DetailRow>
            <DetailRow label="Account type">{form.accountType ? ACCOUNT_TYPE_LABELS[form.accountType as (typeof ACCOUNT_TYPES)[number]] : <Dash />}</DetailRow>
            <DetailRow label="Salary from">{form.effectiveFrom || form.joinedAt ? formatCalendarDate(form.effectiveFrom || form.joinedAt) : <Dash />}</DetailRow>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            No bank details entered.{access.bank ? "" : " Your role cannot add them."}
          </p>
        )}
      </PreviewSection>
    </div>
  );
}

function PreviewSection({ title, onEdit, children }: { title: string; onEdit: (() => void) | undefined; children: ReactNode }) {
  return (
    <section className="rounded-xl border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        {onEdit && (
          <button type="button" onClick={onEdit} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            Edit
          </button>
        )}
      </div>
      <DetailList>{children}</DetailList>
    </section>
  );
}

function formatDraft(address: AddressDraft): string {
  const parts = [address.line1, address.line2, address.city, address.state, address.postalCode, address.country].map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "—";
}
