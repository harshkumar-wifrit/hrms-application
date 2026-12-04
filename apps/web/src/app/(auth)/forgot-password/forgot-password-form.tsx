"use client";

import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { CircleAlert, MailCheck } from "lucide-react";
import { forgotPasswordSchema } from "@hrms/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "cn";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = forgotPasswordSchema.safeParse({ email });
    if (!parsed.success) {
      setFieldError("Enter a valid email address");
      return;
    }
    setFieldError(null);

    startTransition(async () => {
      try {
        await apiClient("/api/auth/forgot-password", { method: "POST", body: parsed.data, skipAuthRetry: true });
        setSent(true);
      } catch (error) {
        setFormError(error instanceof ApiError ? error.message : "Something went wrong. Try again.");
      }
    });
  }

  // The same words whether or not the address has an account, so this page cannot be used to find out who does.
  if (sent) {
    return (
      <div className="space-y-4">
        <div className="flex gap-2 rounded-lg border bg-success-soft p-3 text-sm">
          <MailCheck className="mt-0.5 size-4 shrink-0 text-success" />
          <p>If that email belongs to an account, we have sent a link to reset the password. It works once and expires in 1 hour.</p>
        </div>
        <Link href="/login" className={cn(buttonVariants({ variant: "outline" }), "w-full")}>
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form className="space-y-5" onSubmit={handleSubmit} noValidate>
      <div className="space-y-1.5">
        <label htmlFor="email" className="text-sm font-medium">
          Email
        </label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          placeholder="you@company.in"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={Boolean(fieldError)}
        />
        {fieldError && <p className="text-xs text-destructive">{fieldError}</p>}
      </div>

      {formError && (
        <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <p>{formError}</p>
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? "Sending…" : "Send reset link"}
      </Button>
      <p className="text-center text-sm">
        <Link href="/login" className="text-muted-foreground underline-offset-4 hover:underline">
          Back to sign in
        </Link>
      </p>
    </form>
  );
}
