"use client";

import { useState } from "react";
import {
  employeePersonalInputSchema,
  GENDER_LABELS,
  GENDERS,
  MARITAL_STATUS_LABELS,
  MARITAL_STATUSES,
  type EmployeeAddress,
  type EmployeeDetail,
  type EmployeePersonal,
  type EmployeePersonalFormInput,
} from "@hrms/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DuplicateWarning, Field, SectionSheet } from "../form-parts";
import { useSectionSave, type FieldErrors } from "./use-section-save";

export type AddressForm = { line1: string; line2: string; city: string; state: string; postalCode: string; country: string };

export const EMPTY_ADDRESS: AddressForm = { line1: "", line2: "", city: "", state: "", postalCode: "", country: "India" };
const NOT_SET = "not_set";

export const addressForm = (address: EmployeeAddress | null): AddressForm =>
  address ? { ...address, line2: address.line2 ?? "" } : EMPTY_ADDRESS;

/** A wholly empty address is "no address"; a partly filled one goes to the schema, which names the missing parts. */
export const addressInput = (address: AddressForm): AddressForm | null =>
  [address.line1, address.line2, address.city, address.state, address.postalCode].every((part) => part.trim() === "") ? null : address;

export function AddressFields({
  prefix,
  value,
  errors,
  onChange,
}: {
  prefix: "currentAddress" | "permanentAddress";
  value: AddressForm;
  errors: FieldErrors;
  onChange: (next: AddressForm) => void;
}) {
  const input = (key: keyof AddressForm, label: string, optional = false, className?: string) => {
    const id = `${prefix}-${key}`;
    const error = errors[`${prefix}.${key}`];
    return (
      <Field id={id} label={label} error={error} optional={optional} className={className}>
        <Input
          id={id}
          value={value[key]}
          onChange={(event) => onChange({ ...value, [key]: event.target.value })}
          aria-invalid={Boolean(error)}
        />
      </Field>
    );
  };
  return (
    <div className="space-y-3">
      {input("line1", "Address line 1")}
      {input("line2", "Address line 2", true)}
      <div className="grid grid-cols-2 gap-3">
        {input("city", "City")}
        {input("state", "State")}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {input("postalCode", "Postal code")}
        {input("country", "Country")}
      </div>
    </div>
  );
}

export function ChoiceSelect<T extends string>({
  id,
  value,
  choices,
  labels,
  onChange,
}: {
  id: string;
  value: T | "";
  choices: readonly T[];
  labels: Record<T, string>;
  onChange: (value: T | "") => void;
}) {
  return (
    <Select value={value || NOT_SET} onValueChange={(next) => onChange(next === NOT_SET ? "" : (next as T))}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue>{(selected: string) => (selected === NOT_SET ? "Not given" : labels[selected as T])}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NOT_SET}>Not given</SelectItem>
        {choices.map((choice) => (
          <SelectItem key={choice} value={choice}>
            {labels[choice]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Personal and contact details (spec 34). Every field is optional: collect only what the company needs. */
export function PersonalSheet({
  employeeId,
  personal,
  mobile,
  onClose,
  onSaved,
}: {
  employeeId: string;
  personal: EmployeePersonal;
  /** The directory's mobile number, saved with this section (EMP-006 duplicate check applies). */
  mobile: string | null;
  onClose: () => void;
  onSaved: (item: EmployeeDetail) => void;
}) {
  const [phone, setPhone] = useState(mobile ?? "");
  const [dateOfBirth, setDateOfBirth] = useState(personal.dateOfBirth ?? "");
  const [gender, setGender] = useState<EmployeePersonal["gender"] | "">(personal.gender ?? "");
  const [personalEmail, setPersonalEmail] = useState(personal.personalEmail ?? "");
  const [maritalStatus, setMaritalStatus] = useState<EmployeePersonal["maritalStatus"] | "">(personal.maritalStatus ?? "");
  const [nationality, setNationality] = useState(personal.nationality ?? "");
  // Sent back on every save: the API treats a missing value as "clear it", so leaving it out would erase it.
  const [fatherName, setFatherName] = useState(personal.fatherName ?? "");
  const [current, setCurrent] = useState(addressForm(personal.currentAddress));
  const [permanent, setPermanent] = useState(addressForm(personal.permanentAddress));
  const [sameAsCurrent, setSameAsCurrent] = useState(
    personal.permanentAddress !== null && JSON.stringify(personal.permanentAddress) === JSON.stringify(personal.currentAddress),
  );
  const [duplicateReason, setDuplicateReason] = useState("");
  const { submitting, fieldErrors, formError, duplicates, save } = useSectionSave({ onSaved, onClose });

  function submit() {
    const input: EmployeePersonalFormInput = {
      dateOfBirth,
      gender: gender || null,
      phone,
      personalEmail,
      maritalStatus: maritalStatus || null,
      nationality,
      fatherName,
      currentAddress: addressInput(current),
      permanentAddress: addressInput(sameAsCurrent ? current : permanent),
      ...(duplicates ? { acknowledgeDuplicate: true, duplicateReason } : {}),
    };
    void save(employeePersonalInputSchema, input, {
      method: "PUT",
      path: `/api/core-hr/employees/${employeeId}/personal`,
      success: "Personal details saved",
    });
  }

  return (
    <SectionSheet
      title="Personal & contact"
      description="Every field here is optional — record only what your company needs."
      submitting={submitting}
      submitLabel={duplicates ? "Save anyway" : "Save"}
      formError={formError}
      onSubmit={submit}
      onClose={onClose}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="dob" label="Date of birth" error={fieldErrors.dateOfBirth} optional>
          <Input id="dob" type="date" value={dateOfBirth} onChange={(event) => setDateOfBirth(event.target.value)} aria-invalid={Boolean(fieldErrors.dateOfBirth)} />
        </Field>
        <Field id="gender" label="Gender" error={fieldErrors.gender} optional>
          <ChoiceSelect id="gender" value={gender ?? ""} choices={GENDERS} labels={GENDER_LABELS} onChange={setGender} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="marital" label="Marital status" error={fieldErrors.maritalStatus} optional>
          <ChoiceSelect id="marital" value={maritalStatus ?? ""} choices={MARITAL_STATUSES} labels={MARITAL_STATUS_LABELS} onChange={setMaritalStatus} />
        </Field>
        <Field id="nationality" label="Nationality" error={fieldErrors.nationality} optional>
          <Input id="nationality" value={nationality} onChange={(event) => setNationality(event.target.value)} />
        </Field>
      </div>
      <Field id="mobile" label="Mobile" error={fieldErrors.phone} optional>
        <Input
          id="mobile"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          placeholder="+91 98450 12345"
          aria-invalid={Boolean(fieldErrors.phone)}
        />
      </Field>
      <Field id="personal-email" label="Personal email" error={fieldErrors.personalEmail} optional>
        <Input
          id="personal-email"
          type="email"
          value={personalEmail}
          onChange={(event) => setPersonalEmail(event.target.value)}
          aria-invalid={Boolean(fieldErrors.personalEmail)}
        />
      </Field>
      <Field id="father-name" label="Father's name" error={fieldErrors.fatherName} optional>
        <Input id="father-name" value={fatherName} onChange={(event) => setFatherName(event.target.value)} aria-invalid={Boolean(fieldErrors.fatherName)} />
      </Field>

      <fieldset className="space-y-3">
        <legend className="mb-2 flex items-baseline gap-1.5 text-sm font-medium">
          Current address <span className="text-xs font-normal text-muted-foreground">Optional</span>
        </legend>
        <AddressFields prefix="currentAddress" value={current} errors={fieldErrors} onChange={setCurrent} />
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 flex items-baseline gap-1.5 text-sm font-medium">
          Permanent address <span className="text-xs font-normal text-muted-foreground">Optional</span>
        </legend>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={sameAsCurrent} onCheckedChange={(checked) => setSameAsCurrent(checked === true)} />
          Same as current address
        </label>
        {!sameAsCurrent && <AddressFields prefix="permanentAddress" value={permanent} errors={fieldErrors} onChange={setPermanent} />}
      </fieldset>

      {duplicates && (
        <DuplicateWarning matches={duplicates} reason={duplicateReason} error={fieldErrors.duplicateReason} onReasonChange={setDuplicateReason} />
      )}
    </SectionSheet>
  );
}
