import { AuthShell } from "@/components/auth/auth-shell";
import { LoginForm } from "./login-form";

export default function LoginPage() {
  return (
    <AuthShell
      title="Sign in"
      description="Use your work email. Your company is picked from your account."
      footer="Trouble signing in? Contact your HR team."
    >
      <LoginForm />
    </AuthShell>
  );
}
