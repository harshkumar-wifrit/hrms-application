import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/auth-shell";
import { SetPasswordForm } from "@/components/auth/set-password-form";

// The link carries a one-time token in its query string: never let the browser pass this URL on as a Referer.
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false } };

export default async function AcceptInvitePage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;

  return (
    <AuthShell title="Welcome — choose a password" description="This finishes setting up your account.">
      <SetPasswordForm
        token={typeof token === "string" && token !== "" ? token : null}
        endpoint="/api/auth/accept-invite"
        submitLabel="Activate my account"
        doneMessage="Your account is ready. Sign in with your work email and the password you just chose."
        invalidLinkHelp={{
          text: "Ask your administrator to resend the invite, or request a new link.",
          href: "/forgot-password",
          label: "Send me a new link",
        }}
      />
    </AuthShell>
  );
}
