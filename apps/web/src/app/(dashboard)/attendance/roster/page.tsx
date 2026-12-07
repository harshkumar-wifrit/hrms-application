import { redirect } from "next/navigation";

// Spec 49: the roster now lives under Shifts & policies. This keeps the old address working.
export default function RosterRoute() {
  redirect("/attendance/policies?tab=roster");
}
