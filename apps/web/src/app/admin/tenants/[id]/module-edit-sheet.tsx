"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { BillingBasis, updateTenantModuleSchema, type TenantModuleDetail } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { apiClient, ApiError } from "@/lib/api-client";
import { BILLING_BASIS_LABELS, toDateInputValue } from "./module-status";

type FormState = {
  plan: string;
  price: string;
  billingBasis: BillingBasis;
  seatLimit: string;
  startsAt: string;
  endsAt: string;
  graceDays: string;
};

type FieldKey = keyof FormState;

function toFormState(module: TenantModuleDetail): FormState {
  return {
    plan: module.plan ?? "",
    price: module.price === null ? "" : String(module.price),
    billingBasis: module.billingBasis,
    seatLimit: module.seatLimit === null ? "" : String(module.seatLimit),
    startsAt: toDateInputValue(module.startsAt),
    endsAt: toDateInputValue(module.endsAt),
    graceDays: String(module.graceDays),
  };
}

// A Sheet rather than a Dialog: seven fields is past coding-standards' four-field cap for Dialogs
// (same call spec 09 made for the New tenant form).
export function ModuleEditSheet({
  tenantId,
  tenantName,
  module,
  onOpenChange,
  onSaved,
}: {
  tenantId: string;
  tenantName: string;
  module: TenantModuleDetail | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  return (
    <Sheet open={module !== null} onOpenChange={onOpenChange}>
      <SheetContent className="flex flex-col overflow-y-auto">
        {/* Keyed so each module opens with a fresh form instead of the previous one's edits. */}
        {module && (
          <ModuleEditForm
            key={module.moduleCode}
            tenantId={tenantId}
            tenantName={tenantName}
            module={module}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function ModuleEditForm({
  tenantId,
  tenantName,
  module,
  onClose,
  onSaved,
}: {
  tenantId: string;
  tenantName: string;
  module: TenantModuleDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => toFormState(module));
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  function setField<K extends FieldKey>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = updateTenantModuleSchema.safeParse({
      plan: form.plan.trim() === "" ? null : form.plan,
      price: form.price.trim() === "" ? null : form.price,
      billingBasis: form.billingBasis,
      seatLimit: form.seatLimit.trim() === "" ? null : form.seatLimit,
      startsAt: form.startsAt,
      endsAt: form.endsAt,
      graceDays: form.graceDays.trim() === "" ? 0 : form.graceDays,
    });

    if (!parsed.success) {
      const errors: Partial<Record<FieldKey, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as FieldKey | undefined;
        if (key && key in form) errors[key] ??= issue.message;
      }
      setFieldErrors(errors);
      if (Object.keys(errors).length === 0) setFormError(parsed.error.issues[0]?.message ?? "Check the form.");
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      await apiClient<{ ok: true }>(`/api/tenants/${tenantId}/modules/${module.moduleCode}`, {
        method: "PATCH",
        body: parsed.data,
      });
      toast.success("Subscription updated", { description: "Recorded in the audit log." });
      onSaved();
      onClose();
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const fieldClass = "space-y-1.5";

  return (
    <form onSubmit={handleSubmit} className="flex h-full flex-col" noValidate>
      <SheetHeader>
        <SheetTitle>Module subscription</SheetTitle>
        <SheetDescription>
          {module.moduleName} · {tenantName}
        </SheetDescription>
      </SheetHeader>

      <div className="flex-1 space-y-5 overflow-y-auto px-4">
        <div className="grid grid-cols-2 gap-4">
          <div className={fieldClass}>
            <label htmlFor="m-plan" className="text-sm font-medium">
              Plan
            </label>
            <Input id="m-plan" value={form.plan} onChange={(e) => setField("plan", e.target.value)} placeholder="Standard" />
            {fieldErrors.plan && <p className="text-xs text-destructive">{fieldErrors.plan}</p>}
          </div>
          <div className={fieldClass}>
            <label htmlFor="m-basis" className="text-sm font-medium">
              Billing basis
            </label>
            <Select value={form.billingBasis} onValueChange={(value) => setField("billingBasis", value as BillingBasis)}>
              <SelectTrigger id="m-basis" className="w-full">
                <SelectValue>{(value: BillingBasis) => BILLING_BASIS_LABELS[value] ?? value}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {Object.values(BillingBasis).map((basis) => (
                  <SelectItem key={basis} value={basis}>
                    {BILLING_BASIS_LABELS[basis]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className={fieldClass}>
            <label htmlFor="m-price" className="text-sm font-medium">
              Price (₹)
            </label>
            <Input
              id="m-price"
              type="number"
              min={0}
              step="0.01"
              value={form.price}
              onChange={(e) => setField("price", e.target.value)}
              aria-invalid={Boolean(fieldErrors.price)}
            />
            {fieldErrors.price && <p className="text-xs text-destructive">{fieldErrors.price}</p>}
          </div>
          <div className={fieldClass}>
            <label htmlFor="m-seats" className="text-sm font-medium">
              Seat limit
            </label>
            <Input
              id="m-seats"
              type="number"
              min={1}
              placeholder="No limit"
              value={form.seatLimit}
              onChange={(e) => setField("seatLimit", e.target.value)}
              aria-invalid={Boolean(fieldErrors.seatLimit)}
            />
            {fieldErrors.seatLimit && <p className="text-xs text-destructive">{fieldErrors.seatLimit}</p>}
          </div>
          <div className={fieldClass}>
            <label htmlFor="m-starts" className="text-sm font-medium">
              Starts
            </label>
            <Input
              id="m-starts"
              type="date"
              value={form.startsAt}
              onChange={(e) => setField("startsAt", e.target.value)}
              aria-invalid={Boolean(fieldErrors.startsAt)}
            />
            {fieldErrors.startsAt && <p className="text-xs text-destructive">{fieldErrors.startsAt}</p>}
          </div>
          <div className={fieldClass}>
            <label htmlFor="m-ends" className="text-sm font-medium">
              Ends
            </label>
            <Input
              id="m-ends"
              type="date"
              value={form.endsAt}
              onChange={(e) => setField("endsAt", e.target.value)}
              aria-invalid={Boolean(fieldErrors.endsAt)}
            />
            {fieldErrors.endsAt && <p className="text-xs text-destructive">{fieldErrors.endsAt}</p>}
          </div>
        </div>

        <div className={fieldClass}>
          <label htmlFor="m-grace" className="text-sm font-medium">
            Grace days
          </label>
          <Input
            id="m-grace"
            type="number"
            min={0}
            step={1}
            value={form.graceDays}
            onChange={(e) => setField("graceDays", e.target.value)}
            aria-invalid={Boolean(fieldErrors.graceDays)}
          />
          <p className="text-xs text-muted-foreground">
            Days the module keeps working after it ends. 0 cuts access off immediately.
          </p>
          {fieldErrors.graceDays && <p className="text-xs text-destructive">{fieldErrors.graceDays}</p>}
        </div>

        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}
      </div>

      <SheetFooter className="flex-row justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? "Saving…" : "Save"}
        </Button>
      </SheetFooter>
    </form>
  );
}
