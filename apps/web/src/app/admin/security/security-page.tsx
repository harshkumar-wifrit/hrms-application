"use client";

import { useState } from "react";
import { MfaCard } from "@/components/mfa/mfa-card";
import { ResetMfaDialog } from "@/components/mfa/reset-mfa-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingState } from "@/components/states";
import { FailureView } from "@/app/(dashboard)/settings/failure-view";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";

type PlatformAdmin = { id: string; email: string; name: string | null; status: string; lastSignIn: string | null; mfaEnrolled: boolean };

/** The platform console's own security (spec 32): your two-factor authentication, and resetting another platform admin who is locked out of theirs. */
export function SecurityPage({ currentUserId }: { currentUserId: string }) {
  const { data, failure, reload } = useApiResource<{ items: PlatformAdmin[] }>("/api/platform-admins");
  const [resetting, setResetting] = useState<PlatformAdmin | null>(null);

  return (
    <div className="flex max-w-3xl flex-col gap-6 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold">Security</h1>
        <p className="text-sm text-muted-foreground">Platform admins always sign in with a second factor.</p>
      </div>

      <MfaCard />

      <Card>
        <CardHeader>
          <CardTitle>Platform admins</CardTitle>
          <CardDescription>
            If another platform admin has lost their phone and their recovery codes, reset theirs. They are signed out and set it up again at
            their next sign-in. You cannot reset your own.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {failure ? (
            <FailureView failure={failure} onRetry={reload} />
          ) : !data ? (
            <LoadingState />
          ) : (
            <ul className="divide-y rounded-lg border">
              {data.items.map((admin) => (
                <li key={admin.id} className="flex flex-wrap items-center gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {admin.name ?? admin.email}
                      {admin.id === currentUserId && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">{admin.email}</p>
                  </div>
                  <Badge variant={admin.mfaEnrolled ? "default" : "secondary"}>{admin.mfaEnrolled ? "2FA on" : "2FA off"}</Badge>
                  {admin.id !== currentUserId && admin.mfaEnrolled && (
                    <Button variant="outline" size="sm" onClick={() => setResetting(admin)}>
                      Reset two-factor
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {resetting && (
        <ResetMfaDialog
          name={resetting.name ?? resetting.email}
          endpoint={`/api/platform-admins/${resetting.id}/mfa/reset`}
          onClose={() => setResetting(null)}
          onDone={reload}
        />
      )}
    </div>
  );
}
