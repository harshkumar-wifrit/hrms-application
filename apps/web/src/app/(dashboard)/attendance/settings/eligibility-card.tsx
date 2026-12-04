"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import type { PolicyTypeDetail, PolicyVersionItem } from "@hrms/shared";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/app/(dashboard)/settings/field";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { apiClient } from "@/lib/api-client";
import { formatHolidayDate } from "@/lib/holiday-format";
import { messageOf, type HolidayOptions } from "./holiday-types";

const TYPE = "optional_holiday_eligibility";

type Eligibility = { schemaVersion: 1; eligible: "all" | "selected"; departmentIds: string[]; designationIds: string[] };

/**
 * Who may pick optional holidays (spec 48). Not a second rules store: it is the versioned, effective-dated policy type
 * `optional_holiday_eligibility` (spec 33), edited here company-wide because the generic Policies form has no
 * multi-select. A new version is a draft published at once — audited, lock-checked, and it revokes future picks the
 * new rule no longer allows. Branch- or entity-specific rules stay in Settings → Policies.
 */
export function EligibilityCard({ options, canConfigure }: { options: HolidayOptions; canConfigure: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Optional holiday eligibility</CardTitle>
      </CardHeader>
      <CardContent>
        {canConfigure ? (
          <EligibilityEditor options={options} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Who may pick optional holidays is a company policy. Changing it needs the Policies permission; until a rule is published, every employee a
            calendar covers may pick up to its allowance.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function EligibilityEditor({ options }: { options: HolidayOptions }) {
  const policy = useApiResource<PolicyTypeDetail>(`/api/settings/policies/${TYPE}`);
  if (policy.failure) return <ErrorState message={policy.failure.kind === "error" ? policy.failure.message : "You cannot view policies."} onRetry={policy.reload} />;
  if (!policy.data) return <LoadingState count={2} />;
  return <EligibilityForm key={policy.data.versions.length} detail={policy.data} options={options} onSaved={policy.reload} />;
}

function EligibilityForm({ detail, options, onSaved }: { detail: PolicyTypeDetail; options: HolidayOptions; onSaved: () => void }) {
  const companyVersions = detail.versions.filter((v) => v.scopeType === "none" && v.status !== "draft");
  const current: PolicyVersionItem | undefined = companyVersions.find((v) => v.inForce);
  const upcoming = companyVersions.filter((v) => v.effectiveFrom > detail.today);
  const scoped = detail.versions.filter((v) => v.scopeType !== "none" && v.status !== "draft" && (v.inForce || v.effectiveFrom > detail.today));
  const config = (current?.config ?? detail.defaults) as Eligibility;

  const [eligible, setEligible] = useState<"all" | "selected">(config.eligible);
  const [departments, setDepartments] = useState<string[]>(config.departmentIds);
  const [designations, setDesignations] = useState<string[]>(config.designationIds);
  const [from, setFrom] = useState(detail.today);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameOf = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name ?? "a removed record";
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    let draftId: string | null = null;
    try {
      const body = {
        scopeType: "none",
        scopeId: null,
        effectiveFrom: from,
        changeReason: reason,
        config: { schemaVersion: 1, eligible, departmentIds: eligible === "all" ? [] : departments, designationIds: eligible === "all" ? [] : designations },
      };
      const { item } = await apiClient<{ item: PolicyVersionItem }>(`/api/settings/policies/${TYPE}/drafts`, { method: "POST", body });
      draftId = item.id;
      await apiClient(`/api/settings/policies/versions/${item.id}/publish`, { method: "POST" });
      draftId = null;
      toast.success(`Eligibility updated from ${formatHolidayDate(from)}`);
      setReason("");
      onSaved();
    } catch (err) {
      setError(messageOf(err));
      // A draft that could not be published is discarded, so it never blocks the next attempt.
      if (draftId) await apiClient(`/api/settings/policies/versions/${draftId}`, { method: "DELETE" }).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border bg-muted/40 p-3 text-sm" aria-live="polite">
        <p className="font-medium">In force company-wide{current ? ` since ${formatHolidayDate(current.effectiveFrom)}` : " (nothing published yet)"}:</p>
        <p>
          {config.eligible === "all"
            ? "Every employee a calendar covers."
            : `Only ${[...config.departmentIds.map((id) => nameOf(options.departments, id)), ...config.designationIds.map((id) => nameOf(options.designations, id))].join(", ")}.`}
        </p>
        {upcoming.map((v) => (
          <p key={v.id} className="text-muted-foreground">
            A new rule takes effect on {formatHolidayDate(v.effectiveFrom)}: {v.summary}.
          </p>
        ))}
        {scoped.length > 0 && (
          <p className="text-muted-foreground">
            {scoped.length} entity- or branch-specific rule{scoped.length === 1 ? "" : "s"} override this —{" "}
            <Link className="underline" href="/settings?tab=policies">
              see Settings → Policies
            </Link>
            .
          </p>
        )}
      </div>

      <form onSubmit={save} className="space-y-4" noValidate>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Who may pick optional holidays</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="eligible" checked={eligible === "all"} onChange={() => setEligible("all")} /> All employees
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="radio" name="eligible" checked={eligible === "selected"} onChange={() => setEligible("selected")} /> Selected employee groups
          </label>
        </fieldset>

        {eligible === "selected" && (
          <div className="grid gap-4 md:grid-cols-2">
            <GroupList legend="Departments" items={options.departments} chosen={departments} onToggle={(id, on) => setDepartments((list) => toggle(list, id, on))} />
            <GroupList legend="Designations" items={options.designations} chosen={designations} onToggle={(id, on) => setDesignations((list) => toggle(list, id, on))} />
            <p className="text-xs text-muted-foreground md:col-span-2">An employee is eligible on a date when their department or their designation on that date is listed.</p>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="elig-from" label="Takes effect on">
            <Input id="elig-from" type="date" min={detail.today} value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field id="elig-reason" label="Reason for the change">
            <Textarea id="elig-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
        </div>
        <p className="text-xs text-muted-foreground">
          Publishing revokes employees&apos; future picks the new rule no longer allows (they are notified). Picks already taken are never undone. The
          allowance itself is set on each calendar.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? "Publishing…" : "Publish eligibility"}
        </Button>
      </form>
    </div>
  );
}

function GroupList({
  legend,
  items,
  chosen,
  onToggle,
}: {
  legend: string;
  items: { id: string; name: string }[];
  chosen: string[];
  onToggle: (id: string, on: boolean) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{legend}</legend>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">None defined yet.</p>
      ) : (
        <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2">
          {items.map((item) => (
            <label key={item.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={chosen.includes(item.id)} onChange={(e) => onToggle(item.id, e.target.checked)} />
              {item.name}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
