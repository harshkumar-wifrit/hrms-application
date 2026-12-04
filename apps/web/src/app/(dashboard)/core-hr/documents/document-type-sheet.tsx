"use client";

import { useState } from "react";
import { toast } from "sonner";
import { DOCUMENT_SENSITIVE_GROUPS, type DocumentSensitiveGroup, type DocumentTypeItem } from "@hrms/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient, ApiError } from "@/lib/api-client";
import { Field, SectionSheet } from "../employees/form-parts";
import { parseLeadDays, SENSITIVE_LABELS } from "./document-format";

type Errors = Partial<Record<"code" | "name" | "reminderLeadDays" | "sensitiveGroup" | "employeeCanUpload", string>>;

const SENSITIVE_NONE = "none";

function CheckRow({ id, checked, disabled, onChange, label, hint }: { id: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; label: string; hint: string }) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-sm">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(next) => onChange(next === true)} className="mt-0.5" />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}

/** Add or edit a document type (spec 36, DOC-002). The code is set once; a sensitive type is never the employee's. */
export function DocumentTypeSheet({ type, onClose, onSaved }: { type: DocumentTypeItem | null; onClose: () => void; onSaved: () => void }) {
  const [code, setCode] = useState(type?.code ?? "");
  const [name, setName] = useState(type?.name ?? "");
  const [isMandatory, setIsMandatory] = useState(type?.isMandatory ?? false);
  const [requiresExpiry, setRequiresExpiry] = useState(type?.requiresExpiry ?? false);
  const [leadDays, setLeadDays] = useState(type ? type.reminderLeadDays.join(", ") : "");
  const [sensitiveGroup, setSensitiveGroup] = useState<DocumentSensitiveGroup | null>(type?.sensitiveGroup ?? null);
  const [employeeCanView, setEmployeeCanView] = useState(type?.employeeCanView ?? true);
  const [employeeCanUpload, setEmployeeCanUpload] = useState(type?.employeeCanUpload ?? false);
  const [active, setActive] = useState(type ? type.status === "active" : true);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // A sensitive type is HR's alone, so choosing one takes both employee options away.
  function chooseSensitive(value: string) {
    const group = value === SENSITIVE_NONE ? null : (value as DocumentSensitiveGroup);
    setSensitiveGroup(group);
    if (group) {
      setEmployeeCanView(false);
      setEmployeeCanUpload(false);
    }
  }

  async function submit() {
    const days = parseLeadDays(leadDays);
    if (days === null) {
      setErrors({ reminderLeadDays: "Enter whole numbers of days, separated by commas" });
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);
    const body = { name, isMandatory, requiresExpiry, reminderLeadDays: days, sensitiveGroup, employeeCanView, employeeCanUpload };
    try {
      if (type) {
        await apiClient(`/api/documents/types/${type.id}`, { method: "PATCH", body: { ...body, status: active ? "active" : "inactive" } });
        toast.success(`${name} was saved`);
      } else {
        await apiClient("/api/documents/types", { method: "POST", body: { ...body, code } });
        toast.success(`${name} was added`);
      }
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field) setErrors({ [err.field]: err.message });
      else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SectionSheet
      title={type ? `Edit ${type.name}` : "Add document type"}
      description="What HR collects on employee records, who can see it, and when to remind people it expires."
      submitting={submitting}
      formError={formError}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field id="type-name" label="Name" error={errors.name}>
        <Input id="type-name" value={name} onChange={(event) => setName(event.target.value)} aria-invalid={Boolean(errors.name)} placeholder="e.g. Work visa" />
      </Field>
      <Field id="type-code" label="Code" hint={type ? "The code can't be changed." : "Lowercase letters, digits and underscores. It can't be changed later."} error={errors.code}>
        <Input id="type-code" value={code} disabled={Boolean(type)} onChange={(event) => setCode(event.target.value)} aria-invalid={Boolean(errors.code)} placeholder="e.g. work_visa" className="font-mono" />
      </Field>

      <div className="space-y-3">
        <CheckRow id="type-mandatory" checked={isMandatory} onChange={setIsMandatory} label="Mandatory" hint="Every employee is asked for one on their checklist." />
        <CheckRow id="type-expiry" checked={requiresExpiry} onChange={setRequiresExpiry} label="Expiry date required" hint="Every upload of this type must say when it expires." />
      </div>

      <Field id="type-reminders" label="Reminders" optional hint="Days before expiry to remind the employee and HR, e.g. 60, 15." error={errors.reminderLeadDays}>
        <Input id="type-reminders" value={leadDays} inputMode="numeric" onChange={(event) => setLeadDays(event.target.value)} aria-invalid={Boolean(errors.reminderLeadDays)} placeholder="60, 15" />
      </Field>

      <Field id="type-sensitive" label="Sensitive" hint="Only people allowed to see that kind of data can see or upload these documents." error={errors.sensitiveGroup}>
        <Select value={sensitiveGroup ?? SENSITIVE_NONE} onValueChange={(next) => chooseSensitive(String(next))}>
          <SelectTrigger id="type-sensitive" className="w-full">
            <SelectValue>{(value: string) => (value === SENSITIVE_NONE ? "Not sensitive" : SENSITIVE_LABELS[value as DocumentSensitiveGroup])}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SENSITIVE_NONE}>Not sensitive</SelectItem>
            {DOCUMENT_SENSITIVE_GROUPS.map((group) => (
              <SelectItem key={group} value={group}>
                {SENSITIVE_LABELS[group]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <div className="space-y-3">
        <CheckRow
          id="type-employee-view"
          checked={employeeCanView}
          disabled={Boolean(sensitiveGroup)}
          onChange={(checked) => {
            setEmployeeCanView(checked);
            if (!checked) setEmployeeCanUpload(false);
          }}
          label="Employee can see it"
          hint="On their own record."
        />
        <CheckRow
          id="type-employee-upload"
          checked={employeeCanUpload}
          disabled={Boolean(sensitiveGroup) || !employeeCanView}
          onChange={setEmployeeCanUpload}
          label="Employee can upload it"
          hint="For example, against their checklist."
        />
        {errors.employeeCanUpload && <p className="text-xs text-destructive">{errors.employeeCanUpload}</p>}
        {type && <CheckRow id="type-active" checked={active} onChange={setActive} label="Active" hint="An inactive type takes no new uploads and leaves the checklist. Its documents stay." />}
      </div>
    </SectionSheet>
  );
}
