"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, MailCheck, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { DELIVERY_STATUSES, type DeliveryLogResponse, type DeliveryStatus, type NotificationDeliveryItem } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatDateTime } from "../core-hr/employees/[id]/employee-format";
import { FailureView } from "./failure-view";
import { useApiResource } from "./use-api-resource";

const ANY = "any";

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  queued: "Queued",
  sent: "Sent",
  failed: "Failed",
  dead: "Not deliverable",
};

const STATUS_HINTS: Record<DeliveryStatus, string> = {
  queued: "Waiting to be sent, or waiting for its next attempt.",
  sent: "Handed to the mail provider.",
  failed: "Every attempt failed. You can retry it.",
  dead: "It can never be delivered (the address does not exist, or the account is disabled).",
};

/** Spec 45: why a queued email has not gone yet — held by quiet hours, or waiting for the daily digest. */
function queuedNote(item: NotificationDeliveryItem, timeZone: string): string | null {
  if (item.status !== "queued") return item.inDigest && item.status === "sent" ? "Sent in the daily digest" : null;
  if (item.inDigest) return "Waiting for the daily digest";
  if (item.heldUntil && new Date(item.heldUntil).getTime() > Date.now()) return `Held for quiet hours until ${formatDateTime(item.heldUntil, timeZone)}`;
  return null;
}

function logPath(status: string, page: number): string {
  const params = new URLSearchParams({ page: String(page) });
  if (status !== ANY) params.set("status", status);
  return `/api/settings/notification-deliveries?${params.toString()}`;
}

/**
 * The email delivery log (NTF-005): every email the system tried to send for this company, its status and why it
 * failed, with a retry for a failed one. The in-app notice of a failed email is still in the person's inbox — this is
 * where an admin finds out the email never arrived.
 */
export function DeliveryLogTab({ timeZone }: { timeZone: string }) {
  const [status, setStatus] = useState<string>(ANY);
  const [page, setPage] = useState(1);
  const [retrying, setRetrying] = useState<string | null>(null);
  const log = useApiResource<DeliveryLogResponse>(logPath(status, page));

  async function retry(item: NotificationDeliveryItem) {
    setRetrying(item.id);
    try {
      await apiClient(`/api/settings/notification-deliveries/${item.id}/retry`, { method: "POST" });
      toast.success(`Retrying the email to ${item.recipient.email}`);
      log.reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not retry that email. Try again.");
      log.reload();
    } finally {
      setRetrying(null);
    }
  }

  if (log.failure) return <FailureView failure={log.failure} onRetry={log.reload} />;
  if (!log.data) return <LoadingState />;

  const { items, total, pageSize } = log.data;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const filtered = status !== ANY;

  const retryButton = (item: NotificationDeliveryItem) =>
    item.status === "failed" ? (
      <Button variant="outline" size="sm" disabled={retrying === item.id} onClick={() => retry(item)}>
        <RotateCw />
        {retrying === item.id ? "Retrying…" : "Retry"}
      </Button>
    ) : null;

  return (
    <Card className="gap-0 py-0">
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <Select
          value={status}
          onValueChange={(next) => {
            setStatus(String(next));
            setPage(1);
          }}
        >
          <SelectTrigger className="w-44" aria-label="Filter by status">
            <SelectValue>{(value: string) => (value === ANY ? "All statuses" : (DELIVERY_STATUS_LABELS[value as DeliveryStatus] ?? value))}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All statuses</SelectItem>
            {DELIVERY_STATUSES.map((candidate) => (
              <SelectItem key={candidate} value={candidate}>
                {DELIVERY_STATUS_LABELS[candidate]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-sm text-muted-foreground">
          {total} {total === 1 ? "email" : "emails"}
          {filtered ? ` ${DELIVERY_STATUS_LABELS[status as DeliveryStatus].toLowerCase()}` : ""}
        </p>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={MailCheck}
          title={filtered ? "No emails with this status" : "No emails sent yet"}
          description={filtered ? "Try another status." : "Emails the system sends for your company will appear here, with whether they arrived."}
        />
      ) : (
        <>
          {/* Narrow screens: one block per email, so the error and the Retry button are never off-screen. */}
          <ul className="divide-y md:hidden">
            {items.map((item) => (
              <li key={item.id} className="space-y-2 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={item.status} label={DELIVERY_STATUS_LABELS[item.status]} />
                  <span className="text-xs tabular-nums text-muted-foreground">{formatDateTime(item.createdAt, timeZone)}</span>
                </div>
                {queuedNote(item, timeZone) && <p className="text-xs text-muted-foreground">{queuedNote(item, timeZone)}</p>}
                <p className="text-sm font-medium">{item.notification.title}</p>
                <p className="break-all text-sm text-muted-foreground">
                  {item.notification.typeName} · to {item.recipient.name} ({item.recipient.email})
                </p>
                {item.lastError && <p className="text-sm text-destructive">{item.lastError}</p>}
                <p className="text-xs text-muted-foreground">
                  {item.attempts} {item.attempts === 1 ? "attempt" : "attempts"}
                </p>
                {retryButton(item)}
              </li>
            ))}
          </ul>

          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>To</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Attempts</TableHead>
                  <TableHead>Last error</TableHead>
                  <TableHead className="w-28" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="align-top whitespace-nowrap tabular-nums">{formatDateTime(item.createdAt, timeZone)}</TableCell>
                    <TableCell className="align-top whitespace-normal">
                      <span className="font-medium">{item.notification.title}</span>
                      <span className="block text-xs text-muted-foreground">{item.notification.typeName}</span>
                    </TableCell>
                    <TableCell className="align-top whitespace-normal">
                      {item.recipient.name}
                      <span className="block break-all text-xs text-muted-foreground">{item.recipient.email}</span>
                    </TableCell>
                    <TableCell className="align-top" title={STATUS_HINTS[item.status]}>
                      <StatusBadge status={item.status} label={DELIVERY_STATUS_LABELS[item.status]} />
                      {queuedNote(item, timeZone) && <span className="mt-1 block text-xs text-muted-foreground">{queuedNote(item, timeZone)}</span>}
                    </TableCell>
                    <TableCell className="align-top tabular-nums">{item.attempts}</TableCell>
                    <TableCell className="align-top whitespace-normal text-destructive">{item.lastError ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="align-top">{retryButton(item)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="flex items-center justify-between gap-2 border-t p-3 text-sm text-muted-foreground">
            <span>
              Page {page} of {pageCount}
            </span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((current) => current - 1)}>
                <ChevronLeft />
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage((current) => current + 1)}>
                Next
                <ChevronRight />
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}
