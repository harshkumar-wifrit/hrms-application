import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { defaultLanding } from "@/lib/landing";
import { getSession } from "@/lib/session";
import { MfaSetupClient } from "./mfa-setup-client";

// Deliberately not behind requireTenantSession()/requirePlatformSession(): those send a person who must enrol HERE,
// and this is the one page they can reach until they have (spec 32).
export default async function MfaSetupPage() {
  const session = await getSession();
  if (!session) redirect("/login?next=/mfa-setup");

  const landing = defaultLanding(session);
  if (session.user.mfa.enrolled) redirect(landing);

  return (
    <AuthShell
      title="Set up two-factor authentication"
      description={
        session.user.mfa.required
          ? "Your role requires a second step when you sign in. It takes about a minute."
          : "Add a second step to signing in. It takes about a minute."
      }
      footer={
        <div className="text-left">
          <SignOutButton variant="link" className="h-auto p-0 text-muted-foreground" />
        </div>
      }
    >
      <MfaSetupClient landing={landing} />
    </AuthShell>
  );
}
