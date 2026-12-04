"use client";

import { MfaSetupFlow } from "@/components/mfa/mfa-setup-flow";

export function MfaSetupClient({ landing }: { landing: string }) {
  return (
    <MfaSetupFlow
      completeLabel="Continue"
      onComplete={() => {
        // A hard navigation: the pages behind it were refusing this session until a moment ago.
        window.location.assign(landing);
      }}
    />
  );
}
