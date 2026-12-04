"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, Check } from "lucide-react";
import type { DuplicateMatch, EmployeeCodePreview, EmployeeListItem, EmployeeOptionsResponse } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { apiClient, ApiError } from "@/lib/api-client";
import { DuplicateWarning, duplicateMatchesOf, FormError } from "../form-parts";
import {
  buildOnboardingPayload,
  EMPTY_FORM,
  errorsForStep,
  firstErrorStep,
  serverFieldKey,
  STEPS,
  stepOfField,
  validateWizard,
  type AddressDraft,
  type StepNumber,
  type WizardErrors,
  type WizardForm,
} from "./wizard-model";
import {
  BasicDetailsStep,
  PaymentStep,
  PersonalStep,
  PreviewStep,
  SalaryStep,
  type OrgChoices,
  type WizardAccess,
} from "./wizard-steps";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Add Employee as a full page: five steps, one request at the end. Nothing is written before the
 * final Save, and the form is never stored in the browser or the URL. A section the user may not write is disabled, so
 * it is never sent; the server still refuses it if one were.
 */
export function AddEmployeeWizard({ access }: { access: WizardAccess }) {
  const router = useRouter();
  const [form, setForm] = useState<WizardForm>(EMPTY_FORM);
  const [step, setStep] = useState<StepNumber>(1);
  const [errors, setErrors] = useState<WizardErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [options, setOptions] = useState<EmployeeOptionsResponse | null>(null);
  const [codePreview, setCodePreview] = useState<EmployeeCodePreview | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicateMatch[] | null>(null);
  const [duplicateReason, setDuplicateReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // The form's choices. A tenant with one active legal entity gets it selected, as the single-entity case always did.
  useEffect(() => {
    let ignore = false;
    apiClient<EmployeeOptionsResponse>("/api/core-hr/employees/options")
      .then((loaded) => {
        if (ignore) return;
        setOptions(loaded);
        const active = loaded.legalEntities.filter((entity) => entity.active);
        if (active.length === 1) setForm((current) => (current.legalEntityId ? current : { ...current, legalEntityId: active[0]!.id }));
      })
      .catch((err: unknown) => {
        if (!ignore) setFormError(err instanceof ApiError ? err.message : "Could not load the form choices. Reload to try again.");
      });
    return () => {
      ignore = true;
    };
  }, []);

  // The employee ID format can differ per entity, branch and joining date: ask what a code here looks like.
  useEffect(() => {
    if (!form.legalEntityId || !ISO_DATE.test(form.joinedAt)) return;
    let ignore = false;
    const query = new URLSearchParams({ legalEntityId: form.legalEntityId, joinedAt: form.joinedAt, ...(form.branchId ? { branchId: form.branchId } : {}) });
    apiClient<EmployeeCodePreview>(`/api/core-hr/employees/code-preview?${query}`)
      .then((preview) => {
        if (!ignore) setCodePreview(preview);
      })
      // The field stays typeable; the server decides on save.
      .catch(() => undefined);
    return () => {
      ignore = true;
    };
  }, [form.legalEntityId, form.branchId, form.joinedAt]);

  const codeLocked = codePreview !== null && !codePreview.manualAllowed;

  const org: OrgChoices = useMemo(() => {
    const entityChoices = options?.legalEntities
      .filter((entity) => entity.active)
      .map((entity) => ({ id: entity.id, name: entity.name }));
    const branchChoices = options?.branches
      .filter((branch) => branch.legalEntityId === form.legalEntityId && branch.active)
      .map((branch) => ({ id: branch.id, name: branch.name }));
    const costCentreChoices = options?.costCentres
      .filter((centre) => centre.active)
      .map((centre) => ({ id: centre.id, name: `${centre.code} · ${centre.name}` }));
    return {
      options,
      entityChoices,
      branchChoices,
      costCentreChoices,
      codePreview,
      codeLocked,
      onEntityChange: (id: string) => {
        // A branch belongs to one legal entity, so picking another entity clears the branch.
        setForm((current) => ({ ...current, legalEntityId: id, branchId: "" }));
        setErrors((current) => withoutKeys(current, ["legalEntityId", "branchId"]));
      },
    };
  }, [options, form.legalEntityId, codePreview, codeLocked]);

  const payloadOptions = () => ({
    codeGenerated: codeLocked,
    acknowledgement: duplicates ? { reason: duplicateReason } : null,
  });

  function update<K extends keyof WizardForm>(key: K, value: WizardForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => withoutKeys(current, [key as string]));
  }

  function updateAddress(which: "permanent" | "current", next: AddressDraft) {
    setForm((current) => ({ ...current, [which]: next }));
    setErrors((current) => withoutKeys(current, (Object.keys(next) as (keyof AddressDraft)[]).map((part) => `${which}.${part}`)));
  }

  function goNext() {
    const here = errorsForStep(validateWizard(form, payloadOptions()), step);
    setErrors(here);
    if (Object.keys(here).length > 0) {
      setFormError("Fix the highlighted fields to continue.");
      return;
    }
    setFormError(null);
    setStep((current) => (current < 5 ? ((current + 1) as StepNumber) : current));
  }

  function goBack() {
    setFormError(null);
    setStep((current) => (current > 1 ? ((current - 1) as StepNumber) : current));
  }

  function goTo(target: StepNumber) {
    setFormError(null);
    setErrors({});
    setStep(target);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step < 5) {
      goNext();
      return;
    }

    const opts = payloadOptions();
    const all = validateWizard(form, opts);
    const reasonMissing = duplicates !== null && duplicateReason.trim() === "";
    if (reasonMissing) all.duplicateReason = "Give a reason to save this employee anyway.";
    if (Object.keys(all).length > 0) {
      setErrors(all);
      const elsewhere = firstErrorStep(withoutKeys(all, ["duplicateReason"]));
      setStep(elsewhere ?? 5);
      setFormError("Check the highlighted fields.");
      return;
    }

    setFormError(null);
    setSubmitting(true);
    try {
      await apiClient<{ item: EmployeeListItem }>("/api/core-hr/employees/onboarding", {
        method: "POST",
        body: buildOnboardingPayload(form, opts),
      });
      toast.success("Employee added", { description: "Change recorded in the audit log." });
      router.push("/core-hr/employees");
    } catch (err) {
      const matches = duplicateMatchesOf(err);
      if (matches) {
        setDuplicates(matches);
        setDuplicateReason("");
        setFormError(null);
      } else if (err instanceof ApiError && err.code === "VALIDATION_ERROR") {
        const key = serverFieldKey(err.field);
        if (key) {
          setErrors({ [key]: err.message });
          setStep(stepOfField(key));
        } else {
          setFormError(err.message);
        }
      } else {
        // Nothing was written: the request is one transaction on the server.
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Nothing was saved. Try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  const employeeId = form.employeeCode.trim() || codePreview?.nextCode || "Generated on save";
  const currentStep = STEPS[step - 1]!;
  const isLast = step === 5;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="space-y-2">
        <Button render={<Link href="/core-hr/employees" />} nativeButton={false} variant="ghost" size="sm" className="-ml-2">
          <ArrowLeft /> Back to employees
        </Button>
        <div>
          <h1 className="text-2xl font-semibold">Add employee</h1>
          <p className="text-sm text-muted-foreground">
            Five short steps. Nothing is saved until you press Save employee on the last step.
          </p>
        </div>
      </div>

      <ol aria-label="Progress" className="grid grid-cols-5 gap-2">
        {STEPS.map((item) => {
          const done = item.number < step;
          const reachable = item.number <= step;
          return (
            <li key={item.number} className="min-w-0">
              <button
                type="button"
                onClick={() => reachable && goTo(item.number)}
                disabled={!reachable}
                aria-current={item.number === step ? "step" : undefined}
                className="group flex w-full flex-col items-center gap-1.5 disabled:cursor-not-allowed"
              >
                <span
                  className={
                    "flex size-8 items-center justify-center rounded-full border text-sm font-medium " +
                    (item.number === step
                      ? "border-primary bg-primary text-primary-foreground"
                      : done
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-border text-muted-foreground")
                  }
                >
                  {done ? <Check className="size-4" /> : item.number}
                </span>
                <span className={"hidden truncate text-xs sm:block " + (item.number === step ? "font-medium text-foreground" : "text-muted-foreground")}>
                  {item.title}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="text-center text-sm font-medium sm:hidden">
        Step {step} of 5 · {currentStep.title}
      </p>

      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <Card>
          <CardContent className="space-y-6 pt-6">
            <div className="hidden sm:block">
              <h2 className="text-lg font-semibold">{currentStep.title}</h2>
            </div>

            {step === 1 && <BasicDetailsStep form={form} errors={errors} update={update} updateAddress={updateAddress} org={org} access={access} />}
            {step === 2 && <SalaryStep />}
            {step === 3 && <PersonalStep form={form} errors={errors} update={update} updateAddress={updateAddress} access={access} />}
            {step === 4 && (
              <PaymentStep form={form} errors={errors} update={update} updateAddress={updateAddress} access={access} employeeId={employeeId} />
            )}
            {step === 5 && <PreviewStep form={form} org={org} access={access} onEdit={(target) => goTo(target)} />}

            {step === 5 && duplicates && (
              <DuplicateWarning matches={duplicates} reason={duplicateReason} error={errors.duplicateReason} onReasonChange={setDuplicateReason} />
            )}
            <FormError message={formError} />
          </CardContent>
        </Card>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={goBack} disabled={step === 1 || submitting} className="flex-1 sm:flex-none">
              Back
            </Button>
            <Button render={<Link href="/core-hr/employees" />} nativeButton={false} variant="ghost" className="flex-1 sm:flex-none">
              Cancel
            </Button>
          </div>
          {isLast ? (
            <Button type="submit" disabled={submitting} className="w-full sm:w-auto">
              {submitting ? "Saving…" : duplicates ? "Save anyway" : "Save employee"}
            </Button>
          ) : (
            <Button type="submit" className="w-full sm:w-auto">
              Next
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}

function withoutKeys(errors: WizardErrors, keys: string[]): WizardErrors {
  const next: Record<string, string | undefined> = { ...errors };
  for (const key of keys) delete next[key];
  return next as WizardErrors;
}
