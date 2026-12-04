"use client";

import { useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import {
  updateCompanySchema,
  type CompanySettings,
  type CompanySettingsResponse,
  type UpdateCompanyInput,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, ApiError } from "@/lib/api-client";
import { Field } from "./field";
import { FailureView } from "./failure-view";
import { supportedTimeZones, timeZoneChoices } from "./settings-format";
import { useApiResource } from "./use-api-resource";

type FieldName = keyof UpdateCompanyInput;
type FieldErrors = Partial<Record<FieldName, string>>;

const FIELD_NAMES: readonly FieldName[] = ["name", "timezone", "address", "contactEmail", "contactPhone"];
const isFieldName = (value: string | undefined): value is FieldName => FIELD_NAMES.some((name) => name === value);

export function CompanyTab() {
  const { data, failure, reload } = useApiResource<CompanySettingsResponse>("/api/settings/company");

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) {
    return (
      <Card className="max-w-3xl">
        <CardContent className="space-y-4">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-20 w-full" />
        </CardContent>
      </Card>
    );
  }

  // Remounted with the saved values after every save, so "unchanged" is always measured against the server.
  return <CompanyForm key={JSON.stringify(data.company)} company={data.company} onSaved={reload} />;
}

function CompanyForm({ company, onSaved }: { company: CompanySettings; onSaved: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(company.name);
  const [timezone, setTimezone] = useState(company.timezone);
  const [address, setAddress] = useState(company.address ?? "");
  const [contactEmail, setContactEmail] = useState(company.contactEmail ?? "");
  const [contactPhone, setContactPhone] = useState(company.contactPhone ?? "");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Read once on the client: the browser's own list of zones is what the select offers.
  const choices = useMemo(() => timeZoneChoices(company.timezone, supportedTimeZones()), [company.timezone]);

  const isDirty =
    name.trim() !== company.name ||
    timezone !== company.timezone ||
    address.trim() !== (company.address ?? "") ||
    contactEmail.trim().toLowerCase() !== (company.contactEmail ?? "") ||
    contactPhone.trim() !== (company.contactPhone ?? "");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = updateCompanySchema.safeParse({ name, timezone, address, contactEmail, contactPhone });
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
      await apiClient<CompanySettingsResponse>("/api/settings/company", { method: "PATCH", body: parsed.data });
      const timezoneChanged = parsed.data.timezone !== company.timezone;
      toast.success("Settings saved", {
        description: timezoneChanged ? "Times across the app now show in the new timezone." : "Change recorded in the audit log.",
      });
      onSaved();
      // The shell and every server-rendered page read the tenant's timezone from the session, so re-run them.
      router.refresh();
    } catch (err) {
      if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && isFieldName(err.field)) {
        setFieldErrors({ [err.field]: err.message });
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Card className="max-w-3xl">
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-(--card-spacing)">
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field id="co-name" label="Company name" error={fieldErrors.name} className="space-y-1.5 sm:col-span-2">
            <Input
              id="co-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? "co-name-error" : undefined}
            />
          </Field>

          <Field
            id="co-tz"
            label="Timezone"
            hint="Used for shifts, the daily finalizer and all displayed times."
            error={fieldErrors.timezone}
            className="space-y-1.5 sm:col-span-2"
          >
            <Select value={timezone} onValueChange={(next) => setTimezone(String(next))}>
              <SelectTrigger id="co-tz" className="w-full" aria-invalid={Boolean(fieldErrors.timezone)}>
                <SelectValue>{(value: string) => choices.find((choice) => choice.value === value)?.label ?? value}</SelectValue>
              </SelectTrigger>
              <SelectContent className="max-h-80">
                {choices.map((choice) => (
                  <SelectItem key={choice.value} value={choice.value}>
                    {choice.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {/* Read-only: entities (and each one's fiscal-year start) are edited under Core HR → Organization. */}
          <div className="space-y-1.5 sm:col-span-2">
            <p className="text-sm font-medium">Legal entities</p>
            <p className="text-sm text-muted-foreground">
              {company.legalEntityCount} active legal {company.legalEntityCount === 1 ? "entity" : "entities"}. Manage them, and
              each one&apos;s fiscal-year start, under{" "}
              <Link href="/core-hr/org" className="font-medium text-foreground hover:underline">
                Core HR → Organization
              </Link>
              .
            </p>
          </div>

          <Field id="co-address" label="Address" error={fieldErrors.address} className="space-y-1.5 sm:col-span-2">
            <Textarea
              id="co-address"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              rows={3}
              aria-invalid={Boolean(fieldErrors.address)}
              aria-describedby={fieldErrors.address ? "co-address-error" : undefined}
            />
          </Field>

          <Field id="co-email" label="Contact email" error={fieldErrors.contactEmail}>
            <Input
              id="co-email"
              type="email"
              value={contactEmail}
              onChange={(event) => setContactEmail(event.target.value)}
              aria-invalid={Boolean(fieldErrors.contactEmail)}
              aria-describedby={fieldErrors.contactEmail ? "co-email-error" : undefined}
            />
          </Field>

          <Field id="co-phone" label="Contact phone" error={fieldErrors.contactPhone}>
            <Input
              id="co-phone"
              value={contactPhone}
              onChange={(event) => setContactPhone(event.target.value)}
              placeholder="+91"
              aria-invalid={Boolean(fieldErrors.contactPhone)}
              aria-describedby={fieldErrors.contactPhone ? "co-phone-error" : undefined}
            />
          </Field>

          {formError && (
            <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive sm:col-span-2">
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              <p>{formError}</p>
            </div>
          )}
        </CardContent>

        <CardFooter className="justify-end">
          <Button type="submit" disabled={isSubmitting || !isDirty}>
            {isSubmitting ? "Saving…" : "Save changes"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
