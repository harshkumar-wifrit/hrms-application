import { ForbiddenState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { OnboardingSettingsPage } from "./onboarding-settings-page";

// Spec 46 (ONB-002 [Config]): each company's own onboarding templates and joining-form window (`onboarding:configure`).
export default async function OnboardingSettingsRoute() {
  const result = await requireTenantSession("/settings/onboarding");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  if (!hasPermission(result.session, "onboarding:configure")) {
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Onboarding</h1>
        <p className="text-sm text-muted-foreground">
          The tasks a joining confirmation creates, by who the joiner is. The most specific template wins: designation, then department, then legal
          entity, then the company-wide one. Edit a draft, preview it, then publish — joinings already confirmed keep their tasks.
        </p>
      </div>
      <OnboardingSettingsPage />
    </div>
  );
}
