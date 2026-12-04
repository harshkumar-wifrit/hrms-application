import { cookies } from "next/headers";
import type { Session } from "@hrms/shared";
import { env } from "./env";

// The only place the web app learns who is signed in — it forwards the browser's
// httpOnly session cookie to the API and never inspects the token itself.
export async function getSession(): Promise<Session | null> {
  const cookieHeader = (await cookies()).toString();
  if (!cookieHeader) return null;

  const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/api/auth/me`, {
    headers: { cookie: cookieHeader },
    cache: "no-store",
  });

  if (!res.ok) return null;
  return (await res.json()) as Session;
}
