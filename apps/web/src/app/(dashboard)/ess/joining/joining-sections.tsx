"use client";

import { useState, type ReactNode } from "react";
import { Plus, Save, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  DOCUMENT_ITEM_PREFIX,
  EDUCATION_LEVEL_LABELS,
  EDUCATION_LEVELS,
  GENDER_LABELS,
  GENDERS,
  MARITAL_STATUS_LABELS,
  MARITAL_STATUSES,
  STATUTORY_ID_LABELS,
  STATUTORY_ID_TYPES,
  type EducationLevel,
  type Gender,
  type JoiningFormItemView,
  type MaritalStatus,
  type MyJoiningResponse,
  type StatutoryIdType,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { AddressFields, addressForm, addressInput, ChoiceSelect, type AddressForm } from "../../core-hr/employees/[id]/personal-sheet";
import { Field } from "../../core-hr/employees/form-parts";

type Props = { item: JoiningFormItemView; data: MyJoiningResponse; disabled: boolean; onSaved: (data: MyJoiningResponse) => void };
type Errors = Record<string, string>;

const NATIVE_SELECT = "h-9 w-full rounded-md border bg-background px-3 text-sm disabled:opacity-60";

/** Saves one section; a field-level error is shown under its input, anything else as a toast. */
function useSave(key: string, onSaved: Props["onSaved"]) {
  const [working, setWorking] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const save = async (body: unknown) => {
    setWorking(true);
    setErrors({});
    try {
      onSaved(await apiClient<MyJoiningResponse>(`/api/ess/joining/sections/${key}`, { method: "PUT", body }));
      toast.success("Saved");
    } catch (err) {
      if (err instanceof ApiError && err.field) setErrors({ [err.field]: err.message });
      toast.error(err instanceof ApiError ? err.message : "Could not save.");
    } finally {
      setWorking(false);
    }
  };
  return { working, errors, save };
}

function SaveBar({ working, disabled, onSave }: { working: boolean; disabled: boolean; onSave: () => void }) {
  if (disabled) return null;
  return (
    <div>
      <Button size="sm" onClick={onSave} disabled={working}>
        <Save />Save
      </Button>
    </div>
  );
}

function TextField({ id, label, value, onChange, disabled, error, type = "text", optional = false }: { id: string; label: string; value: string; onChange: (value: string) => void; disabled: boolean; error?: string; type?: string; optional?: boolean }) {
  return (
    <Field id={id} label={label} error={error} optional={optional}>
      <Input id={id} type={type} value={value} disabled={disabled} aria-invalid={Boolean(error)} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

export function SectionEditor(props: Props) {
  switch (props.item.key) {
    case "personal":
      return <PersonalEditor {...props} />;
    case "contact":
      return <ContactEditor {...props} />;
    case "addresses":
      return <AddressesEditor {...props} />;
    case "education":
      return <EducationEditor {...props} />;
    case "emergency_contacts":
      return <EmergencyEditor {...props} />;
    case "dependents":
      return <DependentsEditor {...props} />;
    case "bank":
      return <BankEditor {...props} />;
    case "statutory":
      return <StatutoryEditor {...props} />;
    default:
      return null;
  }
}

function PersonalEditor({ data, disabled, onSaved }: Props) {
  const initial = data.values.personal;
  const [form, setForm] = useState({
    dateOfBirth: initial.dateOfBirth ?? "",
    gender: (initial.gender ?? "") as Gender | "",
    maritalStatus: (initial.maritalStatus ?? "") as MaritalStatus | "",
    nationality: initial.nationality ?? "",
    fatherName: initial.fatherName ?? "",
  });
  const { working, errors, save } = useSave("personal", onSaved);
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id="dob" label="Date of birth" type="date" value={form.dateOfBirth} disabled={disabled} error={errors.dateOfBirth} onChange={(value) => setForm({ ...form, dateOfBirth: value })} />
        <Field id="gender" label="Gender" optional>
          <ChoiceSelect id="gender" value={form.gender} choices={GENDERS} labels={GENDER_LABELS} onChange={(value) => setForm({ ...form, gender: value })} />
        </Field>
        <Field id="marital" label="Marital status" optional>
          <ChoiceSelect id="marital" value={form.maritalStatus} choices={MARITAL_STATUSES} labels={MARITAL_STATUS_LABELS} onChange={(value) => setForm({ ...form, maritalStatus: value })} />
        </Field>
        <TextField id="nationality" label="Nationality" optional value={form.nationality} disabled={disabled} error={errors.nationality} onChange={(value) => setForm({ ...form, nationality: value })} />
        <TextField id="father" label="Father's name" optional value={form.fatherName} disabled={disabled} error={errors.fatherName} onChange={(value) => setForm({ ...form, fatherName: value })} />
      </div>
      <SaveBar working={working} disabled={disabled} onSave={() => save({ ...form, gender: form.gender || null, maritalStatus: form.maritalStatus || null, dateOfBirth: form.dateOfBirth || null })} />
    </div>
  );
}

function ContactEditor({ data, disabled, onSaved }: Props) {
  const [phone, setPhone] = useState(data.values.contact.phone ?? "");
  const [email, setEmail] = useState(data.values.contact.personalEmail ?? "");
  const { working, errors, save } = useSave("contact", onSaved);
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id="phone" label="Mobile number" type="tel" value={phone} disabled={disabled} error={errors.phone} onChange={setPhone} />
        <TextField id="personal-email" label="Personal email" type="email" optional value={email} disabled={disabled} error={errors.personalEmail} onChange={setEmail} />
      </div>
      <SaveBar working={working} disabled={disabled} onSave={() => save({ phone: phone || null, personalEmail: email || null })} />
    </div>
  );
}

function AddressesEditor({ data, disabled, onSaved }: Props) {
  const [current, setCurrent] = useState<AddressForm>(addressForm(data.values.addresses.currentAddress));
  const [permanent, setPermanent] = useState<AddressForm>(addressForm(data.values.addresses.permanentAddress));
  const { working, errors, save } = useSave("addresses", onSaved);
  return (
    <fieldset className="grid gap-4" disabled={disabled}>
      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <legend className="mb-2 text-sm font-medium">Current address</legend>
          <AddressFields prefix="currentAddress" value={current} errors={errors} onChange={setCurrent} />
        </div>
        <div>
          <p className="mb-2 text-sm font-medium">Permanent address</p>
          <AddressFields prefix="permanentAddress" value={permanent} errors={errors} onChange={setPermanent} />
        </div>
      </div>
      <SaveBar working={working} disabled={disabled} onSave={() => save({ currentAddress: addressInput(current), permanentAddress: addressInput(permanent) })} />
    </fieldset>
  );
}

/** A list of rows with add and remove, for education, emergency contacts and dependents. */
function RowList<T>({ rows, setRows, empty, render, disabled, addLabel, label }: { rows: T[]; setRows: (rows: T[]) => void; empty: () => T; render: (row: T, update: (row: T) => void, index: number) => ReactNode; disabled: boolean; addLabel: string; label: string }) {
  return (
    <div className="grid gap-3">
      {rows.length === 0 && <p className="text-sm text-muted-foreground">None added.</p>}
      {rows.map((row, index) => (
        <div key={index} className="grid gap-3 rounded-lg border p-3">
          {render(row, (next) => setRows(rows.map((current, i) => (i === index ? next : current))), index)}
          {!disabled && (
            <div>
              <Button size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, i) => i !== index))} aria-label={`Remove ${label} ${index + 1}`}>
                <Trash2 />Remove
              </Button>
            </div>
          )}
        </div>
      ))}
      {!disabled && rows.length < 20 && (
        <div>
          <Button size="sm" variant="outline" onClick={() => setRows([...rows, empty()])}>
            <Plus />{addLabel}
          </Button>
        </div>
      )}
    </div>
  );
}

type EducationRow = { level: EducationLevel; institution: string; field: string; yearFrom: string; yearTo: string; grade: string };

function EducationEditor({ data, disabled, onSaved }: Props) {
  const [rows, setRows] = useState<EducationRow[]>(
    data.values.education.map((row) => ({ level: row.level, institution: row.institution, field: row.field ?? "", yearFrom: row.yearFrom?.toString() ?? "", yearTo: row.yearTo?.toString() ?? "", grade: row.grade ?? "" })),
  );
  const { working, errors, save } = useSave("education", onSaved);
  const year = (value: string) => (value.trim() ? Number(value) : null);
  return (
    <div className="grid gap-3">
      <RowList
        rows={rows}
        setRows={setRows}
        disabled={disabled}
        label="qualification"
        addLabel="Add qualification"
        empty={(): EducationRow => ({ level: "graduate", institution: "", field: "", yearFrom: "", yearTo: "", grade: "" })}
        render={(row, update, index) => (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={`edu-level-${index}`} label="Level">
              <select id={`edu-level-${index}`} className={NATIVE_SELECT} disabled={disabled} value={row.level} onChange={(event) => update({ ...row, level: event.target.value as EducationLevel })}>
                {EDUCATION_LEVELS.map((level) => <option key={level} value={level}>{EDUCATION_LEVEL_LABELS[level]}</option>)}
              </select>
            </Field>
            <TextField id={`edu-inst-${index}`} label="Institution" value={row.institution} disabled={disabled} onChange={(value) => update({ ...row, institution: value })} />
            <TextField id={`edu-field-${index}`} label="Field of study" optional value={row.field} disabled={disabled} onChange={(value) => update({ ...row, field: value })} />
            <TextField id={`edu-grade-${index}`} label="Grade" optional value={row.grade} disabled={disabled} onChange={(value) => update({ ...row, grade: value })} />
            <TextField id={`edu-from-${index}`} label="Start year" optional type="number" value={row.yearFrom} disabled={disabled} onChange={(value) => update({ ...row, yearFrom: value })} />
            <TextField id={`edu-to-${index}`} label="End year" optional type="number" value={row.yearTo} disabled={disabled} onChange={(value) => update({ ...row, yearTo: value })} />
          </div>
        )}
      />
      {errors.items && <p role="alert" className="text-sm text-destructive">{errors.items}</p>}
      <SaveBar
        working={working}
        disabled={disabled}
        onSave={() => save({ items: rows.map((row) => ({ level: row.level, institution: row.institution, field: row.field || null, yearFrom: year(row.yearFrom), yearTo: year(row.yearTo), grade: row.grade || null })) })}
      />
    </div>
  );
}

type ContactRow = { name: string; relationship: string; phone: string };

function EmergencyEditor({ data, disabled, onSaved }: Props) {
  const [rows, setRows] = useState<ContactRow[]>(data.values.emergencyContacts.map((row) => ({ name: row.name, relationship: row.relationship, phone: row.phone })));
  const { working, save } = useSave("emergency_contacts", onSaved);
  return (
    <div className="grid gap-3">
      <RowList
        rows={rows}
        setRows={setRows}
        disabled={disabled}
        label="contact"
        addLabel="Add contact"
        empty={() => ({ name: "", relationship: "", phone: "" })}
        render={(row, update, index) => (
          <div className="grid gap-3 sm:grid-cols-3">
            <TextField id={`ec-name-${index}`} label="Name" value={row.name} disabled={disabled} onChange={(value) => update({ ...row, name: value })} />
            <TextField id={`ec-rel-${index}`} label="Relationship" value={row.relationship} disabled={disabled} onChange={(value) => update({ ...row, relationship: value })} />
            <TextField id={`ec-phone-${index}`} label="Phone" type="tel" value={row.phone} disabled={disabled} onChange={(value) => update({ ...row, phone: value })} />
          </div>
        )}
      />
      <SaveBar working={working} disabled={disabled} onSave={() => save({ items: rows })} />
    </div>
  );
}

type DependentRow = { name: string; relationship: string; phone: string; dateOfBirth: string };

function DependentsEditor({ data, disabled, onSaved }: Props) {
  const [rows, setRows] = useState<DependentRow[]>(
    data.values.dependents.map((row) => ({ name: row.name, relationship: row.relationship, phone: row.phone ?? "", dateOfBirth: row.dateOfBirth ?? "" })),
  );
  const { working, save } = useSave("dependents", onSaved);
  const locked = disabled || data.values.dependentsRecordedByHr;
  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">Dependents are protected information: only you and authorised HR can see them. If you have none, send this part as it is.</p>
      {data.values.dependentsRecordedByHr && (
        <p className="text-sm text-muted-foreground">HR has already recorded your dependents. Check them and send this part for verification; tell HR if anything is wrong.</p>
      )}
      <RowList
        rows={rows}
        setRows={setRows}
        disabled={locked}
        label="dependent"
        addLabel="Add dependent"
        empty={() => ({ name: "", relationship: "", phone: "", dateOfBirth: "" })}
        render={(row, update, index) => (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField id={`dep-name-${index}`} label="Name" value={row.name} disabled={locked} onChange={(value) => update({ ...row, name: value })} />
            <TextField id={`dep-rel-${index}`} label="Relationship" value={row.relationship} disabled={locked} onChange={(value) => update({ ...row, relationship: value })} />
            <TextField id={`dep-dob-${index}`} label="Date of birth" optional type="date" value={row.dateOfBirth} disabled={locked} onChange={(value) => update({ ...row, dateOfBirth: value })} />
            <TextField id={`dep-phone-${index}`} label="Phone" optional type="tel" value={row.phone} disabled={locked} onChange={(value) => update({ ...row, phone: value })} />
          </div>
        )}
      />
      <SaveBar working={working} disabled={locked} onSave={() => save({ items: rows.map((row) => ({ ...row, phone: row.phone || null, dateOfBirth: row.dateOfBirth || null, isMedicalRelevant: null })) })} />
    </div>
  );
}

function BankEditor({ data, disabled, onSaved }: Props) {
  const current = data.values.bank;
  const [form, setForm] = useState({ accountNumber: "", ifsc: "", bankName: current?.bankName ?? "", holderName: current?.holderName ?? data.employee.name, effectiveFrom: current?.effectiveFrom ?? data.joiningDate });
  const { working, errors, save } = useSave("bank", onSaved);
  return (
    <div className="grid gap-3">
      {current && (
        <p className="text-sm text-muted-foreground">
          On file: {current.bankName}, account ending {current.accountLast4} — {current.status === "pending" ? "waiting for HR to verify; salary is not paid here until then" : "verified"}.
        </p>
      )}
      {!disabled && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField id="acc" label="Account number" value={form.accountNumber} disabled={disabled} error={errors.accountNumber} onChange={(value) => setForm({ ...form, accountNumber: value })} />
            <TextField id="ifsc" label="IFSC" value={form.ifsc} disabled={disabled} error={errors.ifsc} onChange={(value) => setForm({ ...form, ifsc: value })} />
            <TextField id="bank" label="Bank name" value={form.bankName} disabled={disabled} error={errors.bankName} onChange={(value) => setForm({ ...form, bankName: value })} />
            <TextField id="holder" label="Account holder" value={form.holderName} disabled={disabled} error={errors.holderName} onChange={(value) => setForm({ ...form, holderName: value })} />
            <TextField id="eff" label="Salary paid here from" type="date" value={form.effectiveFrom} disabled={disabled} error={errors.effectiveFrom} onChange={(value) => setForm({ ...form, effectiveFrom: value })} />
          </div>
          <p className="text-xs text-muted-foreground">The number is stored encrypted and shown back only as its last four digits.</p>
        </>
      )}
      <SaveBar working={working} disabled={disabled} onSave={async () => { await save(form); setForm((value) => ({ ...value, accountNumber: "", ifsc: "" })); }} />
    </div>
  );
}

function StatutoryEditor({ data, disabled, onSaved }: Props) {
  const [values, setValues] = useState<Record<StatutoryIdType, { idNumber: string; expiresOn: string }>>({
    pan: { idNumber: "", expiresOn: "" },
    uan: { idNumber: "", expiresOn: "" },
    passport: { idNumber: "", expiresOn: data.values.statutory.find((row) => row.type === "passport")?.expiresOn ?? "" },
  });
  const { working, errors, save } = useSave("statutory", onSaved);
  const onFile = new Map(data.values.statutory.map((row) => [row.type, row]));
  return (
    <div className="grid gap-3">
      {onFile.size > 0 && (
        <p className="text-sm text-muted-foreground">
          On file: {[...onFile.values()].map((row) => `${STATUTORY_ID_LABELS[row.type]} ending ${row.last4}${row.recordedByHr ? " (recorded by HR)" : ""}`).join(", ")}. Enter a number again only to change one you entered; tell HR if a number HR recorded is wrong.
        </p>
      )}
      {!disabled && (
        <div className="grid gap-3 sm:grid-cols-2">
          {STATUTORY_ID_TYPES.map((type) => (
            <TextField key={type} id={`sid-${type}`} label={STATUTORY_ID_LABELS[type]} optional value={values[type].idNumber} disabled={disabled || onFile.get(type)?.recordedByHr === true} error={errors.idNumber} onChange={(value) => setValues({ ...values, [type]: { ...values[type], idNumber: value } })} />
          ))}
          <TextField id="sid-passport-expiry" label="Passport expiry" optional type="date" value={values.passport.expiresOn} disabled={disabled || onFile.get("passport")?.recordedByHr === true} onChange={(value) => setValues({ ...values, passport: { ...values.passport, expiresOn: value } })} />
        </div>
      )}
      <SaveBar
        working={working}
        disabled={disabled}
        onSave={async () => {
          const items = STATUTORY_ID_TYPES.filter((type) => values[type].idNumber.trim()).map((type) => ({ type, idNumber: values[type].idNumber, expiresOn: type === "passport" ? values.passport.expiresOn || null : null }));
          if (items.length === 0) {
            toast.error("Enter at least one number.");
            return;
          }
          await save({ items });
          setValues((current) => ({ pan: { ...current.pan, idNumber: "" }, uan: { ...current.uan, idNumber: "" }, passport: { ...current.passport, idNumber: "" } }));
        }}
      />
    </div>
  );
}

/** Uploads one mandatory document through the document store's own two-step upload (spec 36). */
export function DocumentUpload({ item, data, disabled, onUploaded }: { item: JoiningFormItemView; data: MyJoiningResponse; disabled: boolean; onUploaded: () => void }) {
  const typeId = item.key.slice(DOCUMENT_ITEM_PREFIX.length);
  const type = data.documentTypes.find((candidate) => candidate.id === typeId);
  const [file, setFile] = useState<File | null>(null);
  const [expiresOn, setExpiresOn] = useState("");
  const [working, setWorking] = useState(false);
  const upload = async () => {
    if (!file) return;
    setWorking(true);
    try {
      const started = await apiClient<{ item: { id: string }; upload: { method: string; url: string; headers: Record<string, string> } }>("/api/ess/joining/documents/upload-url", {
        method: "POST",
        body: { typeId, filename: file.name, contentType: file.type || "application/octet-stream", sizeBytes: file.size, expiresOn: expiresOn || null },
      });
      const put = await fetch(started.upload.url, { method: started.upload.method, headers: started.upload.headers, body: file });
      if (!put.ok) throw new Error("The upload did not finish. Try again.");
      await apiClient(`/api/ess/joining/documents/${started.item.id}/confirm`, { method: "POST" });
      toast.success("Uploaded");
      setFile(null);
      onUploaded();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not upload.");
    } finally {
      setWorking(false);
    }
  };
  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted-foreground">{item.hasData ? "A file is uploaded." : "Nothing uploaded yet."}</p>
      {!disabled && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Field id={`file-${typeId}`} label="File (PDF or image, up to 10 MB)">
            <Input id={`file-${typeId}`} type="file" accept="application/pdf,image/png,image/jpeg" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
          </Field>
          {type?.requiresExpiry && (
            <Field id={`exp-${typeId}`} label="Expires on">
              <Input id={`exp-${typeId}`} type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} />
            </Field>
          )}
          <Button size="sm" onClick={upload} disabled={!file || working}>
            <Upload />Upload
          </Button>
        </div>
      )}
    </div>
  );
}
