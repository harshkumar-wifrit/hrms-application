"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Clock3, Inbox } from "lucide-react";
import type { MyApprovalsResponse } from "@hrms/shared";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LoadingState, EmptyState } from "@/components/states";
import { apiClient } from "@/lib/api-client";

const since = (hours: number | null) => hours === null ? "Just submitted" : hours < 24 ? `${hours}h waiting` : `${Math.floor(hours / 24)}d waiting`;

export function EssRequestsCard() {
  const [items, setItems] = useState<MyApprovalsResponse["items"] | null>(null);
  useEffect(() => {
    let ignore = false;
    apiClient<MyApprovalsResponse>("/api/approvals/mine?status=open")
      .then((result) => { if (!ignore) setItems(result.items.slice(0, 5)); })
      .catch(() => { if (!ignore) setItems([]); });
    return () => { ignore = true; };
  }, []);

  return <Card className="w-full max-w-2xl gap-4 p-5 text-left">
    <div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold">Waiting on others</h2><p className="text-sm text-muted-foreground">Requests you submitted and who is holding them.</p></div><Button render={<Link href="/requests" />} nativeButton={false} variant="outline" size="sm">All requests</Button></div>
    {items === null ? <LoadingState /> : items.length === 0 ? <EmptyState icon={Inbox} title="Nothing waiting" description="Your open requests will appear here." /> :
      <ul className="divide-y">{items.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"><div><p className="font-medium">{item.requestType.replaceAll("_", " ")}</p><p className="text-muted-foreground">{item.currentApprover ? `With ${item.currentApprover.name}` : "Waiting for an approver"} · {since(item.ageHours)}</p></div>{item.dueAt && <p className="flex items-center gap-1 text-xs text-muted-foreground"><Clock3 className="size-3" />Due {new Date(item.dueAt).toLocaleDateString()}</p>}</li>)}</ul>}
  </Card>;
}
