"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { createTenantSchema, ModuleCode, type CreateTenantInput } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { apiClient, ApiError } from "@/lib/api-client";

const MODULE_LABELS: Record<ModuleCode, string> = {
  [ModuleCode.CoreHr]: "Core HR",
  [ModuleCode.Attendance]: "Attendance",
  [ModuleCode.Ess]: "Employee Self-Service",
  [ModuleCode.Reports]: "Reports",
};

const TENANT_TIMEZONE = "Asia/Kolkata";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

type ModuleFormState = { enabled: boolean; seatLimit: string; startsAt: string; endsAt: string };

function initialModuleState(): Record<ModuleCode, ModuleFormState> {
  const oneYearOut = new Date();
  oneYearOut.setFullYear(oneYearOut.getFullYear() + 1);
  const defaults = { enabled: false, seatLimit: "", startsAt: toIsoDate(new Date()), endsAt: toIsoDate(oneYearOut) };

  return {
    [ModuleCode.CoreHr]: { ...defaults },
    [ModuleCode.Attendance]: { ...defaults },
    [ModuleCode.Ess]: { ...defaults },
    [ModuleCode.Reports]: { ...defaults },
  };
}

type FieldErrors = Partial<Record<"name" | "slug" | "adminName" | "adminEmail", string>>;

export function NewTenantSheet({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEditedManually, setSlugEditedManually] = useState(false);
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [modules, setModules] = useState(initialModuleState);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  function resetForm() {
    setName("");
    setSlug("");
    setSlugEditedManually(false);
    setAdminName("");
    setAdminEmail("");
    setModules(initialModuleState());
    setFieldErrors({});
    setFormError(null);
  }

  function handleNameChange(value: string) {
    setName(value);
    if (!slugEditedManually) setSlug(slugify(value));
  }

  function toggleModule(code: ModuleCode, enabled: boolean) {
    setModules((prev) => ({ ...prev, [code]: { ...prev[code], enabled } }));
  }

  function updateModuleField(code: ModuleCode, field: "seatLimit" | "startsAt" | "endsAt", value: string) {
    setModules((prev) => ({ ...prev, [code]: { ...prev[code], [field]: value } }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const selectedModules = (Object.entries(modules) as [ModuleCode, ModuleFormState][])
      .filter(([, state]) => state.enabled)
      .map(([moduleCode, state]) => ({
        moduleCode,
        seatLimit: state.seatLimit ? Number(state.seatLimit) : undefined,
        startsAt: state.startsAt,
        endsAt: state.endsAt,
      }));

    const parsed = createTenantSchema.safeParse({
      name,
      slug,
      timezone: TENANT_TIMEZONE,
      adminName,
      adminEmail,
      modules: selectedModules,
    });

    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "name" || key === "slug" || key === "adminName" || key === "adminEmail") {
          errors[key] ??= issue.message;
        }
      }
      setFieldErrors(errors);
      if (Object.keys(errors).length === 0) {
        setFormError(parsed.error.issues[0]?.message ?? "Check the form and try again.");
      }
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      await apiClient<{ ok: true }>("/api/tenants", { method: "POST", body: parsed.data as CreateTenantInput });
      toast.success("Tenant created", {
        description: "Set a password for the admin via the seed/admin script to let them sign in.",
      });
      resetForm();
      onOpenChange(false);
      onCreated();
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR" && /slug/i.test(error.message)) {
        setFieldErrors({ slug: error.message });
      } else {
        setFormError(error instanceof ApiError ? error.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) resetForm();
      }}
    >
      <SheetContent className="flex flex-col overflow-y-auto">
        <form onSubmit={handleSubmit} className="flex h-full flex-col" noValidate>
          <SheetHeader>
            <SheetTitle>New tenant</SheetTitle>
            <SheetDescription>Creates the company and invites its first Tenant Admin.</SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-5 overflow-y-auto px-4">
            <div className="space-y-1.5">
              <label htmlFor="t-name" className="text-sm font-medium">
                Company name
              </label>
              <Input
                id="t-name"
                value={name}
                onChange={(event) => handleNameChange(event.target.value)}
                aria-invalid={Boolean(fieldErrors.name)}
              />
              {fieldErrors.name && <p className="text-xs text-destructive">{fieldErrors.name}</p>}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="t-slug" className="text-sm font-medium">
                Slug
              </label>
              <Input
                id="t-slug"
                value={slug}
                onChange={(event) => {
                  setSlugEditedManually(true);
                  setSlug(event.target.value);
                }}
                aria-invalid={Boolean(fieldErrors.slug)}
              />
              {fieldErrors.slug && <p className="text-xs text-destructive">{fieldErrors.slug}</p>}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="t-timezone" className="text-sm font-medium">
                Timezone
              </label>
              <Input id="t-timezone" value={TENANT_TIMEZONE} disabled readOnly />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="t-admin-name" className="text-sm font-medium">
                Tenant Admin name
              </label>
              <Input
                id="t-admin-name"
                value={adminName}
                onChange={(event) => setAdminName(event.target.value)}
                aria-invalid={Boolean(fieldErrors.adminName)}
              />
              {fieldErrors.adminName && <p className="text-xs text-destructive">{fieldErrors.adminName}</p>}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="t-admin-email" className="text-sm font-medium">
                Tenant Admin email
              </label>
              <Input
                id="t-admin-email"
                type="email"
                value={adminEmail}
                onChange={(event) => setAdminEmail(event.target.value)}
                aria-invalid={Boolean(fieldErrors.adminEmail)}
              />
              {fieldErrors.adminEmail && <p className="text-xs text-destructive">{fieldErrors.adminEmail}</p>}
            </div>

            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Modules</legend>
              {(Object.values(ModuleCode) as ModuleCode[]).map((code) => (
                <div key={code} className="space-y-2 rounded-lg border p-3">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={modules[code].enabled} onCheckedChange={(checked) => toggleModule(code, checked)} />
                    {MODULE_LABELS[code]}
                  </label>
                  {modules[code].enabled && (
                    <div className="grid grid-cols-3 gap-2 pl-6">
                      <div className="space-y-1">
                        <label className="text-xs text-muted-foreground" htmlFor={`${code}-seats`}>
                          Seat limit
                        </label>
                        <Input
                          id={`${code}-seats`}
                          type="number"
                          min={1}
                          placeholder="Unlimited"
                          value={modules[code].seatLimit}
                          onChange={(event) => updateModuleField(code, "seatLimit", event.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs text-muted-foreground" htmlFor={`${code}-starts`}>
                          Starts
                        </label>
                        <Input
                          id={`${code}-starts`}
                          type="date"
                          value={modules[code].startsAt}
                          onChange={(event) => updateModuleField(code, "startsAt", event.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs text-muted-foreground" htmlFor={`${code}-ends`}>
                          Ends
                        </label>
                        <Input
                          id={`${code}-ends`}
                          type="date"
                          value={modules[code].endsAt}
                          onChange={(event) => updateModuleField(code, "endsAt", event.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </fieldset>

            {formError && (
              <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
                <CircleAlert className="mt-0.5 size-4 shrink-0" />
                <p>{formError}</p>
              </div>
            )}
          </div>

          <SheetFooter className="flex-row justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Creating…" : "Create tenant"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
