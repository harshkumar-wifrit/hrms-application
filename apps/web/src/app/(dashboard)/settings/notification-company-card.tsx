"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { notificationSettingsSchema, type NotificationSettings, type NotificationSettingsResponse } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { FailureView } from "./failure-view";
import { Field } from "./field";
import { useApiResource } from "./use-api-resource";

/** Settings → Notifications → Company (spec 45, `settings:manage`): quiet hours and the daily digest's default and time. */
export function NotificationCompanyCard() {
  const { data, failure, reload } = useApiResource<NotificationSettingsResponse>("/api/settings/notification-settings");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Company email delivery</CardTitle>
        <CardDescription>
          Defaults for everyone in the company. Each person can choose their own quiet hours and digest in their preferences. Changes apply to
          emails raised from now on and are recorded in the audit log.
        </CardDescription>
      </CardHeader>
      {failure ? (
        <CardContent>
          <FailureView failure={failure} onRetry={reload} />
        </CardContent>
      ) : !data ? (
        <CardContent>
          <LoadingState />
        </CardContent>
      ) : (
        <CompanyForm key={JSON.stringify(data.settings)} initial={data.settings} timeZone={data.timeZone} onSaved={reload} />
      )}
    </Card>
  );
}

type Errors = Partial<Record<keyof NotificationSettings, string>>;

function CompanyForm({ initial, timeZone, onSaved }: { initial: NotificationSettings; timeZone: string; onSaved: () => void }) {
  const [values, setValues] = useState<NotificationSettings>(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isDirty = (Object.keys(initial) as (keyof NotificationSettings)[]).some((key) => initial[key] !== values[key]);
  const set = <K extends keyof NotificationSettings>(key: K, value: NotificationSettings[K]) => setValues((current) => ({ ...current, [key]: value }));

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const parsed = notificationSettingsSchema.safeParse(values);
    if (!parsed.success) {
      const next: Errors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as keyof NotificationSettings | undefined;
        if (key) next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setIsSubmitting(true);
    try {
      await apiClient<NotificationSettingsResponse>("/api/settings/notification-settings", { method: "PUT", body: parsed.data });
      toast.success("Company notification settings saved", { description: "Change recorded in the audit log." });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.field && err.field in values) setErrors({ [err.field]: err.message });
      else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const timeInput = (key: "quietFrom" | "quietTo" | "digestSendAt", id: string, step: number, disabled = false) => (
    <Input
      id={id}
      type="time"
      step={step}
      value={values[key]}
      disabled={disabled}
      onChange={(event) => set(key, event.target.value)}
      aria-invalid={Boolean(errors[key])}
      aria-describedby={errors[key] ? `${id}-error` : undefined}
    />
  );

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-(--card-spacing)">
      <CardContent className="flex flex-col gap-6">
        <fieldset className="flex flex-col gap-4">
          <legend className="mb-2 text-sm font-medium">Quiet hours</legend>
          <label className="flex items-start gap-3 text-sm">
            <Switch checked={values.quietHoursEnabled} onCheckedChange={(next) => set("quietHoursEnabled", next)} aria-label="Hold non-urgent emails during quiet hours" />
            <span>
              <span className="block font-medium">Hold non-urgent emails during quiet hours</span>
              <span className="block text-muted-foreground">
                In-app notices always appear at once. Urgent and immediate emails (security, approvals waiting, decisions, failures) are
                never held.
              </span>
            </span>
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="co-quiet-from" label={`From (${timeZone})`} error={errors.quietFrom}>
              {timeInput("quietFrom", "co-quiet-from", 60, !values.quietHoursEnabled)}
            </Field>
            <Field id="co-quiet-to" label="Until" hint="May cross midnight, e.g. 21:00 until 08:00." error={errors.quietTo}>
              {timeInput("quietTo", "co-quiet-to", 60, !values.quietHoursEnabled)}
            </Field>
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-4">
          <legend className="mb-2 text-sm font-medium">Daily digest</legend>
          <label className="flex items-start gap-3 text-sm">
            <Switch checked={values.digestDefault} onCheckedChange={(next) => set("digestDefault", next)} aria-label="Daily digest on by default" />
            <span>
              <span className="block font-medium">On by default for everyone</span>
              <span className="block text-muted-foreground">
                Low-priority emails are gathered into one email a day. People who chose for themselves keep their choice.
              </span>
            </span>
          </label>
          <Field id="co-digest-at" label={`Send at (${timeZone})`} hint="On the quarter hour, e.g. 08:30." error={errors.digestSendAt} className="space-y-1.5 sm:max-w-[50%]">
            {timeInput("digestSendAt", "co-digest-at", 900)}
          </Field>
        </fieldset>

        {formError && (
          <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
            <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>{formError}</p>
          </div>
        )}
      </CardContent>
      <CardFooter className="justify-end">
        <Button type="submit" disabled={isSubmitting || !isDirty}>
          {isSubmitting ? "Saving…" : "Save company settings"}
        </Button>
      </CardFooter>
    </form>
  );
}
