"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert, Lock } from "lucide-react";
import { toast } from "sonner";
import {
  userQuietHoursSchema,
  type NotificationPreferenceItem,
  type NotificationPreferencesResponse,
  type QuietHoursMode,
  type UpdateNotificationPreferencesInput,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { LoadingState } from "@/components/states";
import { CATEGORY_LABELS } from "@/components/notifications/notification-format";
import { apiClient, ApiError } from "@/lib/api-client";
import { FailureView } from "./failure-view";
import { Field } from "./field";
import { priorityHint, priorityLabel } from "./notification-format";
import { useApiResource } from "./use-api-resource";

type Channel = "inApp" | "email";

/** One switch. A locked one is on and cannot be moved, and says so to a screen reader, not just by its colour. */
function ChannelSwitch({
  label,
  checked,
  available,
  locked,
  busy,
  onChange,
}: {
  label: string;
  checked: boolean;
  available: boolean;
  locked: boolean;
  busy: boolean;
  onChange: (next: boolean) => void;
}) {
  if (!available) {
    return (
      <span className="flex items-center gap-2 text-sm text-muted-foreground">
        <span className="w-8 text-center" aria-hidden="true">
          —
        </span>
        <span>{label}</span>
        <span className="sr-only">not used for this notification</span>
      </span>
    );
  }
  return (
    <label className="flex items-center gap-2 text-sm">
      <Switch checked={checked} disabled={locked || busy} onCheckedChange={onChange} aria-label={`${label}${locked ? " (always on)" : ""}`} />
      <span>{label}</span>
    </label>
  );
}

/**
 * Personal notification settings: quiet hours, digest and per-type preferences. The API locks mandatory notices on.
 */
export function NotificationsTab() {
  const { data, failure, reload } = useApiResource<NotificationPreferencesResponse>("/api/notifications/preferences");
  const [saved, setSaved] = useState<NotificationPreferencesResponse | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  const current = saved ?? data;
  if (!current) return <LoadingState />;

  async function change(item: NotificationPreferenceItem, channel: Channel, next: boolean) {
    const key = `${item.type}:${channel}`;
    const before = current;
    if (!before) return;

    setBusy((keys) => new Set(keys).add(key));
    setSaved({ ...before, items: before.items.map((candidate) => (candidate.type === item.type ? { ...candidate, [channel]: next } : candidate)) });
    try {
      const body: UpdateNotificationPreferencesInput = { changes: [{ type: item.type, [channel]: next }] };
      setSaved(await apiClient<NotificationPreferencesResponse>("/api/notifications/preferences", { method: "PATCH", body }));
    } catch (err) {
      setSaved(before);
      toast.error(err instanceof ApiError ? err.message : "Could not save that. Try again.");
    } finally {
      setBusy((keys) => {
        const rest = new Set(keys);
        rest.delete(key);
        return rest;
      });
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Keyed on the server's values, so a save that comes back resets the form to what is stored. */}
      <DeliveryCard key={JSON.stringify([current.quietHours, current.digest])} preferences={current} onSaved={setSaved} />

      <Card className="gap-0 py-0">
        <div className="border-b p-4">
          <h2 className="font-medium">Notification preferences</h2>
          <p className="text-sm text-muted-foreground">
            Choose how you hear about each kind of notice. These apply to you only. {current.mandatoryReason}
          </p>
        </div>

        <ul className="divide-y">
          {current.items.map((item) => (
            <li key={item.type} className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium">{item.name}</p>
                  <Badge variant="outline">{CATEGORY_LABELS[item.category]}</Badge>
                  <Badge variant="secondary" title={priorityHint(item.deliveryPriority, item.immediate)}>
                    {priorityLabel(item.deliveryPriority, item.immediate)}
                  </Badge>
                  {item.mandatory && (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={current.mandatoryReason}>
                      <Lock className="size-3" aria-hidden="true" />
                      Always on
                    </span>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">{item.description}</p>
              </div>
              <div className="flex shrink-0 items-center gap-6">
                <ChannelSwitch
                  label="In-app"
                  checked={item.inApp}
                  available={item.hasInApp}
                  locked={item.mandatory}
                  busy={busy.has(`${item.type}:inApp`)}
                  onChange={(next) => change(item, "inApp", next)}
                />
                <ChannelSwitch
                  label="Email"
                  checked={item.email}
                  available={item.hasEmail}
                  locked={item.mandatory}
                  busy={busy.has(`${item.type}:email`)}
                  onChange={(next) => change(item, "email", next)}
                />
              </div>
            </li>
          ))}
        </ul>
      </Card>

    </div>
  );
}

// ─── The user's own quiet hours and digest (spec 45) ─────────────────────────────────────────────

const MODES: { value: QuietHoursMode; label: string; hint: (company: NotificationPreferencesResponse["quietHours"]["company"]) => string }[] = [
  {
    value: "company",
    label: "Use the company's quiet hours",
    hint: (company) => (company.enabled ? `Currently ${company.from}–${company.to}.` : "The company has no quiet hours at the moment."),
  },
  { value: "custom", label: "Use my own quiet hours", hint: () => "Choose when non-urgent emails wait." },
  { value: "off", label: "No quiet hours", hint: () => "Send every email as soon as it is raised." },
];

type DeliveryErrors = { from?: string; to?: string };

function DeliveryCard({ preferences, onSaved }: { preferences: NotificationPreferencesResponse; onSaved: (next: NotificationPreferencesResponse) => void }) {
  const { quietHours, digest, timeZone } = preferences;
  const [mode, setMode] = useState<QuietHoursMode>(quietHours.mode);
  const [from, setFrom] = useState(quietHours.from ?? quietHours.company.from);
  const [to, setTo] = useState(quietHours.to ?? quietHours.company.to);
  // "company" = follow the company default; otherwise the user's own choice.
  const [digestChoice, setDigestChoice] = useState<"company" | "on" | "off">(digest.followsCompany ? "company" : digest.enabled ? "on" : "off");
  const [errors, setErrors] = useState<DeliveryErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const initialDigest = digest.followsCompany ? "company" : digest.enabled ? "on" : "off";
  const isDirty =
    mode !== quietHours.mode ||
    (mode === "custom" && (from !== (quietHours.from ?? "") || to !== (quietHours.to ?? ""))) ||
    digestChoice !== initialDigest;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const parsed = userQuietHoursSchema.safeParse({ mode, from: mode === "custom" ? from : null, to: mode === "custom" ? to : null });
    if (!parsed.success) {
      const next: DeliveryErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "from" || key === "to") next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setIsSubmitting(true);
    try {
      const body: UpdateNotificationPreferencesInput = {
        quietHours: parsed.data,
        digest: { enabled: digestChoice === "company" ? null : digestChoice === "on" },
      };
      onSaved(await apiClient<NotificationPreferencesResponse>("/api/notifications/preferences", { method: "PATCH", body }));
      toast.success("Delivery settings saved");
    } catch (err) {
      if (err instanceof ApiError && (err.field === "from" || err.field === "to")) setErrors({ [err.field]: err.message });
      else setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>When emails reach you</CardTitle>
        <CardDescription>
          These affect email only: notices always appear in the app straight away. Urgent and immediate emails (security, approvals waiting
          on you, decisions) are never held. Times are in {timeZone}.
        </CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-(--card-spacing)">
        <CardContent className="flex flex-col gap-6">
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-medium">Quiet hours</legend>
            {MODES.map((option) => (
              <label key={option.value} className="flex items-start gap-3 text-sm">
                <input
                  type="radio"
                  name="quiet-mode"
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => setMode(option.value)}
                  className="mt-0.5 size-4 accent-primary"
                />
                <span>
                  <span className="block font-medium">{option.label}</span>
                  <span className="block text-muted-foreground">{option.hint(quietHours.company)}</span>
                </span>
              </label>
            ))}
            {mode === "custom" && (
              <div className="grid gap-4 pl-7 sm:grid-cols-2">
                <Field id="my-quiet-from" label="From" error={errors.from}>
                  <Input
                    id="my-quiet-from"
                    type="time"
                    step={60}
                    value={from}
                    onChange={(event) => setFrom(event.target.value)}
                    aria-invalid={Boolean(errors.from)}
                    aria-describedby={errors.from ? "my-quiet-from-error" : undefined}
                  />
                </Field>
                <Field id="my-quiet-to" label="Until" hint="May cross midnight, e.g. 22:00 until 07:00." error={errors.to}>
                  <Input
                    id="my-quiet-to"
                    type="time"
                    step={60}
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                    aria-invalid={Boolean(errors.to)}
                    aria-describedby={errors.to ? "my-quiet-to-error" : undefined}
                  />
                </Field>
              </div>
            )}
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 text-sm font-medium">Daily digest</legend>
            <p className="text-sm text-muted-foreground">
              Get low-priority emails (such as document expiry reminders) together in one email a day at {digest.sendAt}, instead of one by
              one. Security, payroll and policy notices are never put in the digest.
            </p>
            {(
              [
                { value: "company", label: `Use the company default (${digest.companyDefault ? "on" : "off"})` },
                { value: "on", label: "On — send me one daily digest" },
                { value: "off", label: "Off — send each email on its own" },
              ] as const
            ).map((option) => (
              <label key={option.value} className="flex items-center gap-3 text-sm">
                <input
                  type="radio"
                  name="digest-choice"
                  value={option.value}
                  checked={digestChoice === option.value}
                  onChange={() => setDigestChoice(option.value)}
                  className="size-4 accent-primary"
                />
                <span>{option.label}</span>
              </label>
            ))}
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
            {isSubmitting ? "Saving…" : "Save delivery settings"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
