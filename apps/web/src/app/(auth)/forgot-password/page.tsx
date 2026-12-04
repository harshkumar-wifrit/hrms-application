import { AuthShell } from "@/components/auth/auth-shell";
import { ForgotPasswordForm } from "./forgot-password-form";

export default function ForgotPasswordPage() {
  return (
    <AuthShell title="Forgot your password?" description="Enter your work email and we will send you a link to choose a new one.">
      <ForgotPasswordForm />
    </AuthShell>
  );
}
