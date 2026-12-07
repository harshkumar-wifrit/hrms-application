"use client";

import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { CircleAlert, CircleCheck } from "lucide-react";
import { newPasswordSchemaFor } from "@hrms/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { passwordPolicyMode } from "@/lib/password-policy";
import { cn } from "cn";
import { PasswordRequirements } from "./password-requirements";

/**
 * Choose a password from an emailed link — used for both "reset" and "accept invite", which differ only in the
 * endpoint and the words. The token comes from the URL and goes straight to the API in the request body.
 */
export function SetPasswordForm({
  token,
  endpoint,
  submitLabel,
  doneMessage,
  invalidLinkHelp,
}: {
  token: string | null;
  endpoint: string;
  submitLabel: string;
  doneMessage: string;
  /** Where a person with a dead link goes next. */
  invalidLinkHelp: { text: string; href: string; label: string };
}) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [linkDead, setLinkDead] = useState(token === null);
  const [done, setDone] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!token) return;

    const parsed = newPasswordSchemaFor(passwordPolicyMode).safeParse(password);
    if (!parsed.success) {
      setErrors({ password: parsed.error.issues[0]?.message });
      return;
    }
    if (password !== confirm) {
      setErrors({ confirm: "The two passwords do not match" });
      return;
    }
    setErrors({});

    startTransition(async () => {
      try {
        await apiClient(endpoint, { method: "POST", body: { token, password }, skipAuthRetry: true });
        setDone(true);
      } catch (error) {
        if (error instanceof ApiError && error.field === "token") {
          setLinkDead(true);
        } else if (error instanceof ApiError && error.field === "password") {
          setErrors({ password: error.message });
        } else {
          setFormError(error instanceof ApiError ? error.message : "Something went wrong. Try again.");
        }
      }
    });
  }

  if (done) {
    return (
      <div className="space-y-4">
        <div className="flex gap-2 rounded-lg border bg-success-soft p-3 text-sm">
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
          <p>{doneMessage}</p>
        </div>
        <Link href="/login" className={cn(buttonVariants(), "w-full")}>
          Go to sign in
        </Link>
      </div>
    );
  }

  if (linkDead) {
    return (
      <div className="space-y-4">
        <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <p>This link is invalid or has expired. {invalidLinkHelp.text}</p>
        </div>
        <Link href={invalidLinkHelp.href} className={cn(buttonVariants({ variant: "outline" }), "w-full")}>
          {invalidLinkHelp.label}
        </Link>
      </div>
    );
  }

  return (
    <form className="space-y-5" onSubmit={handleSubmit} noValidate>
      <div className="space-y-1.5">
        <label htmlFor="password" className="text-sm font-medium">
          New password
        </label>
        <Input
          id="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={Boolean(errors.password)}
          aria-describedby="password-rules"
        />
        {errors.password && <p className="text-xs text-destructive">{errors.password}</p>}
        <div id="password-rules">
          <PasswordRequirements password={password} />
        </div>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="confirm" className="text-sm font-medium">
          Confirm new password
        </label>
        <Input
          id="confirm"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
          aria-invalid={Boolean(errors.confirm)}
        />
        {errors.confirm && <p className="text-xs text-destructive">{errors.confirm}</p>}
      </div>

      {formError && (
        <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <p>{formError}</p>
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? "Saving…" : submitLabel}
      </Button>
    </form>
  );
}
