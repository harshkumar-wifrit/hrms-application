"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { CircleAlert } from "lucide-react";
import { loginSchema, mfaVerifySchema, type Session } from "@hrms/shared";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "cn";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { defaultLanding } from "@/lib/landing";

function isSafeNextPath(path: string): boolean {
  return /^\/(?!\/)/.test(path);
}

// A page the person was sent here from wins; otherwise the platform console, the staff dashboard or ESS (spec 26a).
function landingFor(session: Session): string {
  const params = new URLSearchParams(window.location.search);
  const next = params.get("next");
  if (next && isSafeNextPath(next)) return next;
  return defaultLanding(session);
}

type FieldErrors = { email?: string; password?: string };

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // The password was right and the account has a second factor: the code is the second step (spec 32).
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "email") errors.email ??= "Enter a valid email address";
        if (issue.path[0] === "password") errors.password ??= "Password is required";
      }
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});

    startTransition(async () => {
      try {
        const result = await apiClient<{ ok?: boolean; mfaRequired?: boolean }>("/api/auth/login", {
          method: "POST",
          body: parsed.data,
          skipAuthRetry: true,
        });
        if (result.mfaRequired) {
          setNeedsCode(true);
          return;
        }
        const session = await apiClient<Session>("/api/auth/me");
        router.push(landingFor(session));
      } catch (error) {
        setFormError(
          error instanceof ApiError ? error.message : "Something went wrong. Try again."
        );
      }
    });
  }

  function backToPassword(message: string | null) {
    setNeedsCode(false);
    setCode("");
    setUseRecovery(false);
    setCodeError(null);
    setPassword("");
    setFormError(message);
  }

  function handleCodeSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCodeError(null);

    const parsed = mfaVerifySchema.safeParse(useRecovery ? { recoveryCode: code } : { code });
    if (!parsed.success) {
      setCodeError(parsed.error.issues[0]?.message ?? "Enter a code");
      return;
    }

    startTransition(async () => {
      try {
        await apiClient("/api/auth/mfa/verify", { method: "POST", body: parsed.data, skipAuthRetry: true });
        const session = await apiClient<Session>("/api/auth/me");
        router.push(landingFor(session));
      } catch (error) {
        // 401: a wrong code says so; a spent, expired or voided challenge (five wrong codes, five minutes) starts over.
        if (error instanceof ApiError && error.status === 401 && error.message !== "That code is not correct") {
          backToPassword(error.message);
          return;
        }
        setCodeError(error instanceof ApiError ? error.message : "Something went wrong. Try again.");
      }
    });
  }

  if (needsCode) {
    return (
      <form className="space-y-5" onSubmit={handleCodeSubmit} noValidate>
        <div>
          <h2 className="text-base font-semibold">Enter your code</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {useRecovery
              ? "Enter one of the recovery codes you saved when you set up two-factor authentication. Each works once."
              : "Open your authenticator app and enter the 6-digit code for this account."}
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="mfa-login-code" className="text-sm font-medium">
            {useRecovery ? "Recovery code" : "6-digit code"}
          </label>
          <Input
            id="mfa-login-code"
            inputMode={useRecovery ? "text" : "numeric"}
            autoComplete="one-time-code"
            placeholder={useRecovery ? "abcde-fghij" : "123 456"}
            maxLength={useRecovery ? 40 : 7}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            aria-invalid={Boolean(codeError)}
            autoFocus
          />
          {codeError && (
            <p role="alert" className="text-xs text-destructive">
              {codeError}
            </p>
          )}
        </div>

        <Button type="submit" className="w-full" disabled={isPending}>
          {isPending ? "Checking…" : "Verify and sign in"}
        </Button>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="link"
            size="xs"
            className="px-0"
            onClick={() => {
              setUseRecovery((current) => !current);
              setCode("");
              setCodeError(null);
            }}
          >
            {useRecovery ? "Use my authenticator app" : "Use a recovery code"}
          </Button>
          <Button type="button" variant="link" size="xs" className="px-0" onClick={() => backToPassword(null)}>
            Back to sign in
          </Button>
        </div>
      </form>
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
          aria-invalid={Boolean(fieldErrors.email)}
        />
        {fieldErrors.email && <p className="text-xs text-destructive">{fieldErrors.email}</p>}
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor="password" className="text-sm font-medium">
            Password
          </label>
          <Link href="/forgot-password" className={cn(buttonVariants({ variant: "link", size: "xs" }))}>
            Forgot password?
          </Link>
        </div>
        <Input
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={Boolean(fieldErrors.password)}
        />
        {fieldErrors.password && <p className="text-xs text-destructive">{fieldErrors.password}</p>}
      </div>

      {formError && (
        <div className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">{formError}</p>
            <p className="text-destructive/80">
              Check your details and try again. After 5 failed attempts the account is locked for a
              while — you can still reset your password.
            </p>
          </div>
        </div>
      )}

      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
