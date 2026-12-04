import { ForbiddenState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { OnboardingPage } from "./onboarding-page";

// Spec 46: joinings to verify, confirm or cancel (`onboarding:manage`). The API enforces it and scopes every joiner to
// the caller's reach; this renders the right state instead of a screen of failed requests.
export default async function OnboardingRoute() {
  const result = await requireTenantSession("/core-hr/onboarding");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  if (!hasPermission(result.session, "onboarding:manage")) {
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }
  return <OnboardingPage timeZone={result.session.tenant?.timezone ?? "UTC"} />;
}
