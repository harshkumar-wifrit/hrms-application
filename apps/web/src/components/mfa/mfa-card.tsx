"use client";

import { useCallback, useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { MFA_SETUP_PATH, type MfaRecoveryCodesResponse, type MfaSetupResponse, type MfaStatus } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { MfaProofDialog } from "./mfa-proof-dialog";
import { FlowError, MfaSetupFlow } from "./mfa-setup-flow";
import { RecoveryCodes } from "./recovery-codes";

const formatDate = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Settings → Security (and the platform console): turn two-factor authentication on or off and manage its recovery codes. */
export function MfaCard() {
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settingUp, setSettingUp] = useState(false);
  const [dialog, setDialog] = useState<"disable" | "regenerate" | "replace" | null>(null);
  const [replacement, setReplacement] = useState<MfaSetupResponse | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);

  const load = useCallback(() => {
    apiClient<MfaStatus>("/api/auth/mfa").then(
      (next) => {
        setStatus(next);
        setError(null);
      },
      (err) => setError(err instanceof ApiError ? err.message : "Something went wrong. Try again."),
    );
  }, []);

  useEffect(load, [load]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Two-factor authentication
          {status && <Badge variant={status.enrolled ? "default" : "secondary"}>{status.enrolled ? "On" : "Off"}</Badge>}
        </CardTitle>
        <CardDescription>
          Sign in with a code from an authenticator app as well as your password, so a stolen password alone is not enough.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <FlowError message={error} />}
        {!status && !error && <LoadingState />}

        {status && !status.enrolled && !settingUp && (
          <div className="space-y-3">
            {status.required && (
              <p className="flex gap-2 rounded-lg border bg-warning-soft p-3 text-sm">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                Your role requires two-factor authentication.
              </p>
            )}
            <Button onClick={() => setSettingUp(true)}>Set up authenticator</Button>
          </div>
        )}

        {status && !status.enrolled && settingUp && (
          <MfaSetupFlow
            onComplete={() => {
              setSettingUp(false);
              load();
            }}
          />
        )}

        {status?.enrolled && replacement && (
          <MfaSetupFlow
            replacement={replacement}
            onComplete={() => {
              setReplacement(null);
              load();
            }}
          />
        )}

        {status?.enrolled && !replacement && (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm">
              <ShieldCheck className="size-4 text-success" aria-hidden="true" />
              On since {status.confirmedAt ? formatDate(status.confirmedAt) : "—"}
            </p>
            <p className={status.recoveryCodesRemaining <= 2 ? "text-sm text-warning" : "text-sm text-muted-foreground"}>
              {status.recoveryCodesRemaining} of 10 recovery codes left
              {status.recoveryCodesRemaining <= 2 ? " — replace them soon." : "."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setDialog("regenerate")}>
                Replace recovery codes
              </Button>
              <Button variant="outline" onClick={() => setDialog("replace")}>
                Replace authenticator
              </Button>
              {status.canTurnOff && (
                <Button variant="outline" onClick={() => setDialog("disable")}>
                  Turn off
                </Button>
              )}
            </div>
          </div>
        )}
      </CardContent>

      {dialog === "disable" && (
        <MfaProofDialog<{ ok: true }>
          title="Turn off two-factor authentication?"
          description={
            status?.required
              ? "Your role requires it, so you will be asked to set it up again straight away."
              : "Enter your password and a code to confirm. You can turn it on again at any time."
          }
          endpoint="/api/auth/mfa/disable"
          submitLabel="Turn off"
          destructive
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            toast.success("Two-factor authentication is off");
            // A required role is held to set-up again; a hard navigation lets the server say so.
            if (status?.required) window.location.assign(MFA_SETUP_PATH);
            else load();
          }}
        />
      )}
      {dialog === "replace" && (
        <MfaProofDialog<MfaSetupResponse>
          title="Replace your authenticator?"
          description="For a new or lost phone. Your current app keeps working until the new one is confirmed. Enter your password and a code (or a recovery code) to start."
          endpoint="/api/auth/mfa/setup"
          submitLabel="Continue"
          onClose={() => setDialog(null)}
          onDone={(result) => {
            setDialog(null);
            setReplacement(result);
          }}
        />
      )}
      {dialog === "regenerate" && (
        <MfaProofDialog<MfaRecoveryCodesResponse>
          title="Replace your recovery codes?"
          description="The old codes stop working at once. Enter your password and a code to confirm."
          endpoint="/api/auth/mfa/recovery-codes"
          submitLabel="Replace codes"
          onClose={() => setDialog(null)}
          onDone={(result) => {
            setDialog(null);
            setNewCodes(result.recoveryCodes);
            load();
          }}
        />
      )}
      {newCodes && (
        <Dialog open onOpenChange={(open) => !open && setNewCodes(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Your new recovery codes</DialogTitle>
              <DialogDescription>Save them now. Each works once, and they are not shown again.</DialogDescription>
            </DialogHeader>
            <RecoveryCodes codes={newCodes} />
            <DialogFooter>
              <Button onClick={() => setNewCodes(null)}>I have saved them</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}
