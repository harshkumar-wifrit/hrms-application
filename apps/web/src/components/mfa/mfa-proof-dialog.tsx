"use client";

import { useState, type FormEvent } from "react";
import { mfaProofSchema } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { FlowError } from "./mfa-setup-flow";

/**
 * Asks for the password AND a code (or a recovery code) before a change to the second factor — turning it off, or
 * replacing the recovery codes. `onDone` gets whatever the server answered.
 */
export function MfaProofDialog<T>({
  title,
  description,
  endpoint,
  submitLabel,
  destructive = false,
  onClose,
  onDone,
}: {
  title: string;
  description: string;
  endpoint: string;
  submitLabel: string;
  destructive?: boolean;
  onClose: () => void;
  onDone: (result: T) => void;
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [errors, setErrors] = useState<{ password?: string; code?: string; form?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = mfaProofSchema.safeParse(useRecovery ? { password, recoveryCode: code } : { password, code });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setErrors(issue?.path[0] === "password" ? { password: issue.message } : { code: issue?.message ?? "Enter a code" });
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      onDone(await apiClient<T>(endpoint, { method: "POST", body: parsed.data }));
    } catch (err) {
      if (err instanceof ApiError && err.field === "password") setErrors({ password: err.message });
      else if (err instanceof ApiError && (err.field === "code" || err.field === "recoveryCode")) setErrors({ code: err.message });
      else setErrors({ form: err instanceof ApiError ? err.message : "Something went wrong. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <label htmlFor="proof-password" className="text-sm font-medium">
              Password
            </label>
            <Input
              id="proof-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={Boolean(errors.password)}
              autoFocus
            />
            {errors.password && <p className="text-xs text-destructive">{errors.password}</p>}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="proof-code" className="text-sm font-medium">
              {useRecovery ? "Recovery code" : "6-digit code"}
            </label>
            <Input
              id="proof-code"
              inputMode={useRecovery ? "text" : "numeric"}
              autoComplete="one-time-code"
              placeholder={useRecovery ? "abcde-fghij" : "123 456"}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              aria-invalid={Boolean(errors.code)}
            />
            {errors.code && <p className="text-xs text-destructive">{errors.code}</p>}
            <Button
              type="button"
              variant="link"
              size="xs"
              className="px-0"
              onClick={() => {
                setUseRecovery((current) => !current);
                setCode("");
                setErrors({});
              }}
            >
              {useRecovery ? "Use a code from my app instead" : "Use a recovery code instead"}
            </Button>
          </div>

          {errors.form && <FlowError message={errors.form} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy}>
              {busy ? "Working…" : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
