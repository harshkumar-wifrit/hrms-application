import { redirect } from "next/navigation";

/** Approval notices (NT-01–NT-04, NT-21) link to `/requests/<id>`; the Requests screen opens it from its query string. */
export default async function RequestLinkRoute({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/requests?requestId=${encodeURIComponent(id)}`);
}
