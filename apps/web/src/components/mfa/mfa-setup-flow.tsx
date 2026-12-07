"use client";

import { useState, type FormEvent } from "react";
import { CircleAlert, Copy } from "lucide-react";
import { toast } from "sonner";
import { mfaConfirmSchema, type MfaRecoveryCodesResponse, type MfaSetupResponse } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { RecoveryCodes } from "./recovery-codes";

type Step = { name: "start" } | { name: "scan"; setup: MfaSetupResponse } | { name: "codes"; codes: string[] };

/** The manual key in groups of four, the way an authenticator app shows it. */
const groupKey = (secret: string): string => secret.replace(/(.{4})/g, "$1 ").trim();

export function FlowError({ message }: { message: string }) {
  return (
    <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

/**
 * Set up an authenticator app: scan (or type the key), prove it with the first code, then save the recovery codes.
 * Nothing is on until the first code is accepted; the codes are shown once, here.
 */
export function MfaSetupFlow({
  onComplete,
  completeLabel = "Done",
  replacement,
}: {
  onComplete: () => void;
  completeLabel?: string;
  /** A replacement already started with password and code (decision OWN-16): begins at the scan step. */
  replacement?: MfaSetupResponse;
}) {
  const [step, setStep] = useState<Step>(replacement ? { name: "scan", setup: replacement } : { name: "start" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  async function begin() {
    setError(null);
    setBusy(true);
    try {
      setStep({ name: "scan", setup: await apiClient<MfaSetupResponse>("/api/auth/mfa/setup", { method: "POST" }) });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const token = step.name === "scan" ? step.setup.replacementToken : undefined;
    const parsed = mfaConfirmSchema.safeParse(token ? { code, replacementToken: token } : { code });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter the 6-digit code");
      return;
    }
    setBusy(true);
    try {
      const result = await apiClient<MfaRecoveryCodesResponse>("/api/auth/mfa/confirm", { method: "POST", body: parsed.data });
      setStep({ name: "codes", codes: result.recoveryCodes });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (step.name === "start") {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          You will need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or Authy.
        </p>
        {error && <FlowError message={error} />}
        <Button type="button" onClick={begin} disabled={busy}>
          {busy ? "Starting…" : "Set up authenticator"}
        </Button>
      </div>
    );
  }

  if (step.name === "scan") {
    const { setup } = step;
    return (
      <form className="space-y-4" onSubmit={confirm} noValidate>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Open your authenticator app and add an account.</li>
          <li>Scan the QR code, or choose “enter a setup key” and type the key below.</li>
          <li>Enter the 6-digit code the app shows.</li>
        </ol>
        <div className="flex flex-wrap items-start gap-4">
          {/* A data URL of the QR code the server drew; the secret never goes to a third-party QR service. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qrDataUrl} alt="QR code for your authenticator app" width={160} height={160} className="rounded-lg border bg-white p-1" />
          <div className="min-w-0 space-y-1.5">
            <p className="text-xs font-medium">Can’t scan? Type this key</p>
            <p className="font-mono text-sm break-all select-all">{groupKey(setup.secret)}</p>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => navigator.clipboard.writeText(setup.secret).then(() => toast.success("Key copied"), () => toast.error("Could not copy the key"))}
            >
              <Copy data-icon="inline-start" /> Copy key
            </Button>
          </div>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="mfa-code" className="text-sm font-medium">
            6-digit code
          </label>
          <Input
            id="mfa-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123 456"
            maxLength={7}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            aria-invalid={Boolean(error)}
            autoFocus
          />
        </div>
        {error && <FlowError message={error} />}
        <Button type="submit" disabled={busy}>
          {busy ? "Checking…" : setup.replacementToken ? "Replace authenticator" : "Turn on"}
        </Button>
      </form>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-medium">{replacement ? "Your new authenticator is on" : "Two-factor authentication is on"}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Save these recovery codes now. Each works once if you lose your phone, and they are not shown again.
        </p>
      </div>
      <RecoveryCodes codes={step.codes} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} className="size-4" />
        I have saved my recovery codes
      </label>
      <Button type="button" onClick={onComplete} disabled={!saved}>
        {completeLabel}
      </Button>
    </div>
  );
}
