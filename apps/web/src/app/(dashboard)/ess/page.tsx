import { redirect } from "next/navigation";
import { requireAnySession } from "@/lib/require-session";

export default async function EssPlaceholderPage() {
  await requireAnySession("/ess");
  redirect("/employee");
}
