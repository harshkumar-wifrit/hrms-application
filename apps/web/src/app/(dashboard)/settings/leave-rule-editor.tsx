"use client";

import { useEffect, useState } from "react";
import { GENDERS, GENDER_LABELS } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api-client";

type LeaveType = { id: string; name: string; code: string; unit: "day" | "hour"; status: string };
type DocumentType = { id: string; name: string };
export type LeaveRule = ReturnType<typeof emptyRule>;
export type LeaveConfig = { schemaVersion: 1; policyName: string; rules: LeaveRule[] };

const emptyRule = (leaveTypeId: string) => ({
  leaveTypeId,
  eligibility: { genders: null as string[] | null, minimumTenureDays: 0, probation: "allowed", probationCap: null as string | null },
  application: { halfDayAllowed: false, minimumNoticeDays: 0, maximumBackdateDays: 0, maximumConsecutive: null as string | null, documentThreshold: null as string | null, documentTypeId: null as string | null },
  balance: { overdraftAllowed: false, maximumOverdraft: "0", insufficientBalance: "block" },
  accrual: { frequency: "none", annualGrant: null as string | null, monthlyAmount: null as string | null, monthlyDay: null as number | null, proRata: "none", joiningDayCutoff: null as number | null, rounding: "none", probation: "accrue_unusable" },
  leaveYearStartMonth: null as number | null,
  carryForward: { cap: "0", expiryMonths: null as number | null, excess: "lapse", maximumEncashable: null as string | null },
});

const options = (values: readonly [string, string][]) => values.map(([value, label]) => <option key={value} value={value}>{label}</option>);
const SelectField = ({ label, value, values, onChange }: { label: string; value: string; values: readonly [string, string][]; onChange: (next: string) => void }) =>
  <label className="block text-sm">{label}<select className="mt-1 w-full rounded-md border bg-background p-2" value={value} onChange={(event) => onChange(event.target.value)}>{options(values)}</select></label>;
const NumberField = ({ label, value, unit, integer = false, onChange }: { label: string; value: number | string | null; unit?: string; integer?: boolean; onChange: (next: string) => void }) =>
  <label className="block text-sm">{label}{unit ? ` (${unit})` : ""}<Input type="number" min={0} step={integer || typeof value === "number" ? 1 : "0.01"} value={value ?? ""} onChange={(event) => onChange(event.target.value)} /></label>;
const Toggle = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) =>
  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />{label}</label>;

export function LeaveRuleEditor({ value, onChange, errors = {} }: { value: LeaveConfig; onChange: (next: LeaveConfig) => void; errors?: Record<string, string> }) {
  const [types, setTypes] = useState<LeaveType[]>([]);
  const [documents, setDocuments] = useState<DocumentType[]>([]);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    let live = true;
    Promise.all([
      apiClient<{ items: LeaveType[] }>("/api/settings/leave-types"),
      apiClient<{ items: DocumentType[] }>("/api/settings/leave-document-types"),
    ]).then(([leave, docs]) => { if (live) { setTypes(leave.items); setDocuments(docs.items); } })
      .catch((cause) => { if (live) setLoadError(cause instanceof Error ? cause.message : "Options could not be loaded"); });
    return () => { live = false; };
  }, []);
  const add = (id: string) => onChange({ ...value, rules: [...value.rules, emptyRule(id)] });
  const update = (index: number, section: "eligibility" | "application" | "balance" | "accrual" | "carryForward" | null, key: string, next: unknown) => {
    const rules = structuredClone(value.rules);
    const target = section ? rules[index]![section] as unknown as Record<string, unknown> : rules[index] as unknown as Record<string, unknown>;
    target[key] = next;
    onChange({ ...value, rules });
  };
  const updateGroup = (index: number, section: "eligibility" | "application" | "balance" | "accrual" | "carryForward", changes: Record<string, unknown>) => {
    const rules = structuredClone(value.rules);
    Object.assign(rules[index]![section], changes);
    onChange({ ...value, rules });
  };
  const remove = (index: number) => onChange({ ...value, rules: value.rules.filter((_, position) => position !== index) });
  const available = types.filter((type) => type.status === "active" && !value.rules.some((rule) => rule.leaveTypeId === type.id));
  return <div className="space-y-5">
    <label className="block text-sm">Policy name<Input value={value.policyName} onChange={(event) => onChange({ ...value, policyName: event.target.value })} /></label>
    <div><h3 className="font-semibold">Leave type rules</h3><p className="text-sm text-muted-foreground">Add each leave type this policy covers. A missing rule does not grant leave.</p></div>
    {loadError && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
    {errors.rules && <p role="alert" className="text-sm text-destructive">{errors.rules}</p>}
    {errors.policyName && <p role="alert" className="text-sm text-destructive">Policy name: {errors.policyName}</p>}
    <div className="flex flex-wrap gap-2"><select aria-label="Add leave type" id="leave-rule-add" className="rounded-md border bg-background p-2 text-sm" defaultValue=""><option value="">Choose a leave type</option>{available.map((type) => <option key={type.id} value={type.id}>{type.name} ({type.code})</option>)}</select><Button type="button" variant="outline" onClick={() => { const select = document.getElementById("leave-rule-add") as HTMLSelectElement | null; if (select?.value) { add(select.value); select.value = ""; } }}>Add rule</Button></div>
    {value.rules.map((rule, index) => {
      const type = types.find((item) => item.id === rule.leaveTypeId);
      const unit = type?.unit === "hour" ? "hours" : "days";
      const set = (section: "eligibility" | "application" | "balance" | "accrual" | "carryForward" | null, key: string, next: unknown) => update(index, section, key, next);
      return <section className="space-y-5 rounded-lg border p-4" key={rule.leaveTypeId} aria-label={type?.name ?? "Leave type rule"}>
        <div className="flex justify-between gap-3"><h4 className="font-semibold">{type?.name ?? "Existing leave type"} · {unit}</h4><Button type="button" variant="ghost" onClick={() => remove(index)}>Remove</Button></div>
        {Object.entries(errors).filter(([field]) => field.startsWith(`rules.${index}.`)).map(([field, message]) => <p role="alert" className="text-sm text-destructive" key={field}>{field.split(".").slice(2).join(" ").replace(/([A-Z])/g, " $1")}: {message}</p>)}
        <div className="space-y-3"><h5 className="border-b pb-1 font-medium">Eligibility</h5><div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2"><Toggle label="Any gender" checked={rule.eligibility.genders === null} onChange={(checked) => set("eligibility", "genders", checked ? null : [])} />{rule.eligibility.genders !== null && <div className="flex flex-wrap gap-3">{GENDERS.map((gender) => <Toggle key={gender} label={GENDER_LABELS[gender]} checked={rule.eligibility.genders?.includes(gender) ?? false} onChange={(checked) => set("eligibility", "genders", checked ? [...(rule.eligibility.genders ?? []), gender] : (rule.eligibility.genders ?? []).filter((item) => item !== gender))} />)}</div>}</div>
          <NumberField label="Minimum employment tenure" unit="calendar days" integer value={rule.eligibility.minimumTenureDays} onChange={(next) => set("eligibility", "minimumTenureDays", Number(next))} />
          <SelectField label="During probation" value={rule.eligibility.probation} values={[["allowed", "Allowed"], ["not_allowed", "Not allowed"], ["capped", "Allowed with a cap"]]} onChange={(next) => updateGroup(index, "eligibility", { probation: next, probationCap: next === "capped" ? rule.eligibility.probationCap : null })} />
          {rule.eligibility.probation === "capped" && <NumberField label="Probation cap" unit={unit} value={rule.eligibility.probationCap} onChange={(next) => set("eligibility", "probationCap", next || null)} />}
        </div></div>
        <div className="space-y-3"><h5 className="border-b pb-1 font-medium">Application rules</h5><div className="grid gap-3 sm:grid-cols-2">
          {type?.unit === "day" && <Toggle label="Allow half-day leave" checked={rule.application.halfDayAllowed} onChange={(next) => set("application", "halfDayAllowed", next)} />}
          <NumberField label="Minimum advance notice" unit="calendar days" integer value={rule.application.minimumNoticeDays} onChange={(next) => set("application", "minimumNoticeDays", Number(next))} />
          <NumberField label="Maximum backdating" unit="calendar days" integer value={rule.application.maximumBackdateDays} onChange={(next) => set("application", "maximumBackdateDays", Number(next))} />
          <NumberField label="Maximum consecutive leave" unit={unit} value={rule.application.maximumConsecutive} onChange={(next) => set("application", "maximumConsecutive", next || null)} />
          <Toggle label="Require a supporting document above a threshold" checked={rule.application.documentThreshold !== null} onChange={(checked) => updateGroup(index, "application", { documentThreshold: checked ? "0" : null, documentTypeId: null })} />
          {rule.application.documentThreshold !== null && <><NumberField label="Document threshold" unit={unit} value={rule.application.documentThreshold} onChange={(next) => set("application", "documentThreshold", next || null)} /><SelectField label="Required document type" value={rule.application.documentTypeId ?? ""} values={[["", "Choose a document type"], ...documents.map((item) => [item.id, item.name] as [string, string])]} onChange={(next) => set("application", "documentTypeId", next || null)} /></>}
        </div></div>
        <div className="space-y-3"><h5 className="border-b pb-1 font-medium">Balance</h5><div className="grid gap-3 sm:grid-cols-2">
          <Toggle label="Allow overdraft" checked={rule.balance.overdraftAllowed} onChange={(checked) => updateGroup(index, "balance", { overdraftAllowed: checked, maximumOverdraft: checked ? rule.balance.maximumOverdraft : "0" })} />
          {rule.balance.overdraftAllowed && <NumberField label="Maximum overdraft" unit={unit} value={rule.balance.maximumOverdraft} onChange={(next) => set("balance", "maximumOverdraft", next)} />}
          <SelectField label="Insufficient balance" value={rule.balance.insufficientBalance} values={[["block", "Block request"], ["convert_to_unpaid", "Convert to unpaid leave"]]} onChange={(next) => set("balance", "insufficientBalance", next)} />
        </div></div>
        <div className="space-y-3"><h5 className="border-b pb-1 font-medium">Accrual</h5><div className="grid gap-3 sm:grid-cols-2">
          <SelectField label="Accrual frequency" value={rule.accrual.frequency} values={[["none", "No accrual"], ["yearly", "Yearly grant"], ["monthly", "Monthly accrual"]]} onChange={(next) => { const accrual = { ...rule.accrual, frequency: next, annualGrant: next === "yearly" ? "0" : null, monthlyAmount: next === "monthly" ? "0" : null, monthlyDay: next === "monthly" ? 1 : null, proRata: next === "none" ? "none" : rule.accrual.proRata, joiningDayCutoff: next === "none" ? null : rule.accrual.joiningDayCutoff, rounding: next === "none" ? "none" : rule.accrual.rounding }; const rules = structuredClone(value.rules); rules[index]!.accrual = accrual; onChange({ ...value, rules }); }} />
          {rule.accrual.frequency === "yearly" && <NumberField label="Annual grant" unit={unit} value={rule.accrual.annualGrant} onChange={(next) => set("accrual", "annualGrant", next || null)} />}
          {rule.accrual.frequency === "monthly" && <><NumberField label="Monthly amount" unit={unit} value={rule.accrual.monthlyAmount} onChange={(next) => set("accrual", "monthlyAmount", next || null)} /><NumberField label="Monthly accrual day" integer value={rule.accrual.monthlyDay} onChange={(next) => set("accrual", "monthlyDay", next ? Number(next) : null)} /></>}
          {rule.accrual.frequency !== "none" && <><SelectField label="New joiner pro-rata" value={rule.accrual.proRata} values={[["none", "No pro-rata"], ["days", "By days"], ["months", "By months"]]} onChange={(next) => updateGroup(index, "accrual", { proRata: next, joiningDayCutoff: next === "months" ? rule.accrual.joiningDayCutoff : null })} />{rule.accrual.proRata === "months" && <NumberField label="Joining day cut-off" integer value={rule.accrual.joiningDayCutoff} onChange={(next) => set("accrual", "joiningDayCutoff", next ? Number(next) : null)} />}<SelectField label="Rounding" value={rule.accrual.rounding} values={[["none", "None"], ["nearest_half", "Nearest 0.5"], ["down_half", "Down to 0.5"], ["up_half", "Up to 0.5"]]} onChange={(next) => set("accrual", "rounding", next)} /><SelectField label="During probation" value={rule.accrual.probation} values={[["accrue_unusable", "Accrue, use after confirmation"], ["no_accrual", "Do not accrue until confirmation"]]} onChange={(next) => set("accrual", "probation", next)} /></>}
        </div></div>
        <div className="space-y-3"><h5 className="border-b pb-1 font-medium">Leave year</h5><SelectField label="Start month" value={String(rule.leaveYearStartMonth ?? "")} values={[["", "Inherit entity fiscal year"], ...Array.from({ length: 12 }, (_, month) => [String(month + 1), new Intl.DateTimeFormat("en", { month: "long" }).format(new Date(2020, month, 1))] as [string, string])]} onChange={(next) => set(null, "leaveYearStartMonth", next ? Number(next) : null)} /></div>
        <div className="space-y-3"><h5 className="border-b pb-1 font-medium">Carry-forward and encashment</h5><div className="grid gap-3 sm:grid-cols-2">
          <NumberField label="Carry-forward cap" unit={unit} value={rule.carryForward.cap} onChange={(next) => set("carryForward", "cap", next)} />
          <NumberField label="Carried leave expires after" unit="months" integer value={rule.carryForward.expiryMonths} onChange={(next) => set("carryForward", "expiryMonths", next ? Number(next) : null)} />
          <SelectField label="Excess balance" value={rule.carryForward.excess} values={[["lapse", "Lapse"], ["encashable", "Eligible for encashment"]]} onChange={(next) => updateGroup(index, "carryForward", { excess: next, maximumEncashable: next === "lapse" ? null : rule.carryForward.maximumEncashable })} />
          {rule.carryForward.excess === "encashable" && <NumberField label="Maximum encashable" unit={unit} value={rule.carryForward.maximumEncashable} onChange={(next) => set("carryForward", "maximumEncashable", next || null)} />}
        </div></div>
      </section>;
    })}
  </div>;
}
