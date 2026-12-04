import { redirect } from "next/navigation";

// Policies live in the Settings tabs; this is the address the spec gives them (`/settings/policies`).
export default function PoliciesRoute() {
  redirect("/settings?tab=policies");
}
