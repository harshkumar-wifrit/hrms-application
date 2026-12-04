import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/auth-shell";
import { SetPasswordForm } from "@/components/auth/set-password-form";

// The link carries a one-time token in its query string: never let the browser pass this URL on as a Referer.
export const metadata: Metadata = { referrer: "no-referrer", robots: { index: false } };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;

  return (
    <AuthShell title="Choose a new password" description="You will be signed out of every device and asked to sign in again.">
      <SetPasswordForm
        token={typeof token === "string" && token !== "" ? token : null}
        endpoint="/api/auth/reset-password"
        submitLabel="Set new password"
        doneMessage="Your password was changed and every device was signed out. Sign in with the new one."
        invalidLinkHelp={{ text: "Ask for a new link.", href: "/forgot-password", label: "Send me a new link" }}
      />
    </AuthShell>
  );
}
