"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert, Laptop, LogOut } from "lucide-react";
import { toast } from "sonner";
import {
  passwordRequestSchemas,
  securityPolicySchema,
  type SecurityPolicy,
  type SecurityPolicyResponse,
  type SessionsResponse,
} from "@hrms/shared";
import { PasswordRequirements } from "@/components/auth/password-requirements";
import { MfaCard } from "@/components/mfa/mfa-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { passwordPolicyMode } from "@/lib/password-policy";
import { formatDateTime } from "../core-hr/employees/[id]/employee-format";
import { Field } from "./field";
import { FailureView } from "./failure-view";
import { useApiResource } from "./use-api-resource";

/** Settings → Security (spec 31): the signed-in user's own devices and password, and — for `settings:manage` — the company's sign-in policy. */
export function SecurityTab({ timeZone, canManagePolicy, userEmail }: { timeZone: string; canManagePolicy: boolean; userEmail: string }) {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <MfaCard />
      <SessionsCard timeZone={timeZone} />
      <ChangePasswordCard userEmail={userEmail} />
      {canManagePolicy && <PolicyCard />}
    </div>
  );
}

// ─── Devices ─────────────────────────────────────────────────────────────────────────────────

function SessionsCard({ timeZone }: { timeZone: string }) {
  const { data, failure, reload } = useApiResource<SessionsResponse>("/api/auth/sessions");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [signingOutAll, setSigningOutAll] = useState(false);

  async function revoke(id: string) {
    setBusyId(id);
    try {
      const result = await apiClient<{ signedOut: boolean }>(`/api/auth/sessions/${id}`, { method: "DELETE" });
      if (result.signedOut) {
        // A hard navigation, like the API client's: the signed-in page must not stay in the router cache.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign("/login");
        return;
      }
      toast.success("That device was signed out");
      reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      reload();
    } finally {
      setBusyId(null);
    }
  }

  async function signOutEverywhere() {
    setSigningOutAll(true);
    try {
      await apiClient("/api/auth/sessions", { method: "DELETE" });
      // This device is signed out too; the next page load is the sign-in page.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      setSigningOutAll(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Where you are signed in</CardTitle>
        <CardDescription>Sign out any device you do not recognise. A device you have not used for a while is signed out on its own.</CardDescription>
      </CardHeader>
      <CardContent>
        {failure ? (
          <FailureView failure={failure} onRetry={reload} />
        ) : !data ? (
          <LoadingState />
        ) : (
          <ul className="divide-y rounded-lg border">
            {data.items.map((session) => (
              <li key={session.id} className="flex flex-wrap items-center gap-3 p-3">
                <Laptop className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {session.device}
                    {session.current && <Badge variant="secondary">This device</Badge>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {session.ip ? `${session.ip} · ` : ""}Last active {formatDateTime(session.lastUsedAt, timeZone)}
                  </p>
                </div>
                <Button variant="ghost" size="sm" disabled={busyId === session.id || signingOutAll} onClick={() => revoke(session.id)}>
                  {session.current ? "Sign out" : "Sign out this device"}
                </Button>
              </li>
            ))}
            {data.items.length === 0 && <li className="p-3 text-sm text-muted-foreground">No other sessions.</li>}
          </ul>
        )}
      </CardContent>
      <CardFooter className="justify-end">
        <Button variant="outline" onClick={signOutEverywhere} disabled={signingOutAll}>
          <LogOut data-icon="inline-start" />
          {signingOutAll ? "Signing out…" : "Sign out everywhere"}
        </Button>
      </CardFooter>
    </Card>
  );
}

// ─── Change password ─────────────────────────────────────────────────────────────────────────

type PasswordErrors = { currentPassword?: string; newPassword?: string; confirm?: string };

function ChangePasswordCard({ userEmail }: { userEmail: string }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<PasswordErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = passwordRequestSchemas(passwordPolicyMode).changePassword.safeParse({ currentPassword, newPassword });
    if (!parsed.success) {
      const next: PasswordErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "currentPassword" || key === "newPassword") next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    if (newPassword !== confirm) {
      setErrors({ confirm: "The two passwords do not match" });
      return;
    }
    setErrors({});
    setIsSubmitting(true);

    try {
      await apiClient("/api/auth/change-password", { method: "POST", body: parsed.data });
      toast.success("Password changed", { description: "Your other devices were signed out." });
      setCurrentPassword("");
      setNewPassword("");
      setConfirm("");
    } catch (err) {
      if (err instanceof ApiError && (err.field === "currentPassword" || err.field === "newPassword")) {
        setErrors({ [err.field]: err.message });
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Change password</CardTitle>
        <CardDescription>Changing it signs out every other device.</CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-(--card-spacing)">
        <CardContent className="grid gap-4 sm:max-w-sm">
          <Field id="sec-current" label="Current password" error={errors.currentPassword}>
            <Input
              id="sec-current"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              aria-invalid={Boolean(errors.currentPassword)}
              aria-describedby={errors.currentPassword ? "sec-current-error" : undefined}
            />
          </Field>
          <Field id="sec-new" label="New password" error={errors.newPassword}>
            <Input
              id="sec-new"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              aria-invalid={Boolean(errors.newPassword)}
              aria-describedby={errors.newPassword ? "sec-new-error" : undefined}
            />
          </Field>
          <PasswordRequirements password={newPassword} context={{ email: userEmail }} />
          <Field id="sec-confirm" label="Confirm new password" error={errors.confirm}>
            <Input
              id="sec-confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              aria-invalid={Boolean(errors.confirm)}
              aria-describedby={errors.confirm ? "sec-confirm-error" : undefined}
            />
          </Field>
          {formError && (
            <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              <p>{formError}</p>
            </div>
          )}
        </CardContent>
        <CardFooter className="justify-end">
          <Button type="submit" disabled={isSubmitting || !currentPassword || !newPassword}>
            {isSubmitting ? "Saving…" : "Change password"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

// ─── Company policy ──────────────────────────────────────────────────────────────────────────

function PolicyCard() {
  const { data, failure, reload } = useApiResource<SecurityPolicyResponse>("/api/settings/security-policy");

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;
  // Remounted with the saved values after every save, so "unchanged" is always measured against the server.
  return <PolicyForm key={JSON.stringify(data.policy)} policy={data.policy} onSaved={reload} />;
}

function PolicyForm({ policy, onSaved }: { policy: SecurityPolicy; onSaved: () => void }) {
  const [lockoutMinutes, setLockoutMinutes] = useState(String(policy.lockoutMinutes));
  const [idleTimeoutMinutes, setIdleTimeoutMinutes] = useState(String(policy.idleTimeoutMinutes));
  const [maxDelegationDays, setMaxDelegationDays] = useState(String(policy.maxDelegationDays));
  const [errors, setErrors] = useState<Partial<Record<keyof SecurityPolicy, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isDirty =
    lockoutMinutes.trim() !== String(policy.lockoutMinutes) ||
    idleTimeoutMinutes.trim() !== String(policy.idleTimeoutMinutes) ||
    maxDelegationDays.trim() !== String(policy.maxDelegationDays);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = securityPolicySchema.safeParse({
      lockoutMinutes: lockoutMinutes.trim() === "" ? Number.NaN : Number(lockoutMinutes),
      idleTimeoutMinutes: idleTimeoutMinutes.trim() === "" ? Number.NaN : Number(idleTimeoutMinutes),
      maxDelegationDays: maxDelegationDays.trim() === "" ? Number.NaN : Number(maxDelegationDays),
    });
    if (!parsed.success) {
      const next: Partial<Record<keyof SecurityPolicy, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "lockoutMinutes" || key === "idleTimeoutMinutes") next[key] ??= issue.message.startsWith("Invalid input") ? "Enter a number of minutes" : issue.message;
        if (key === "maxDelegationDays") next[key] ??= issue.message.startsWith("Invalid input") ? "Enter a number of days" : issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setIsSubmitting(true);

    try {
      await apiClient<SecurityPolicyResponse>("/api/settings/security-policy", { method: "PUT", body: parsed.data });
      toast.success("Security policy saved", { description: "Change recorded in the audit log." });
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && (err.field === "lockoutMinutes" || err.field === "idleTimeoutMinutes" || err.field === "maxDelegationDays")) {
        setErrors({ [err.field]: err.message });
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Company security policy</CardTitle>
        <CardDescription>Applies to everyone in the company: sign-in rules from the next attempt or session refresh, and delegations from the next one made.</CardDescription>
      </CardHeader>
      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-(--card-spacing)">
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field
            id="pol-lock"
            label="Lock time after 5 failed sign-ins (minutes)"
            hint="The person can still reset their password."
            error={errors.lockoutMinutes}
          >
            <Input
              id="pol-lock"
              inputMode="numeric"
              value={lockoutMinutes}
              onChange={(event) => setLockoutMinutes(event.target.value)}
              aria-invalid={Boolean(errors.lockoutMinutes)}
              aria-describedby={errors.lockoutMinutes ? "pol-lock-error" : undefined}
            />
          </Field>
          <Field
            id="pol-idle"
            label="Sign out after being idle for (minutes)"
            hint="Measured to within about 15 minutes."
            error={errors.idleTimeoutMinutes}
          >
            <Input
              id="pol-idle"
              inputMode="numeric"
              value={idleTimeoutMinutes}
              onChange={(event) => setIdleTimeoutMinutes(event.target.value)}
              aria-invalid={Boolean(errors.idleTimeoutMinutes)}
              aria-describedby={errors.idleTimeoutMinutes ? "pol-idle-error" : undefined}
            />
          </Field>
          <Field
            id="pol-delegation"
            label="Longest delegation of approvals (days)"
            hint="How long a manager can hand their approvals to a substitute."
            error={errors.maxDelegationDays}
          >
            <Input
              id="pol-delegation"
              inputMode="numeric"
              value={maxDelegationDays}
              onChange={(event) => setMaxDelegationDays(event.target.value)}
              aria-invalid={Boolean(errors.maxDelegationDays)}
              aria-describedby={errors.maxDelegationDays ? "pol-delegation-error" : undefined}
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
            {isSubmitting ? "Saving…" : "Save policy"}
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}
