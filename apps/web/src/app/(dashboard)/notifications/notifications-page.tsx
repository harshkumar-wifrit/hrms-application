"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BellOff, CheckCheck, Settings } from "lucide-react";
import { toast } from "sonner";
import { NOTIFICATION_CATEGORIES, type NotificationCategory, type NotificationItem, type NotificationListResponse } from "@hrms/shared";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { announceNotificationsChanged, onNotificationsChanged } from "@/components/notifications/notification-events";
import { CATEGORY_LABELS, destinationOf } from "@/components/notifications/notification-format";
import { NotificationRow } from "@/components/notifications/notification-row";
import { apiClient, ApiError } from "@/lib/api-client";

type ReadFilter = "all" | "unread";
const ANY_CATEGORY = "any";

function listPath(read: ReadFilter, category: string, cursor: string | null): string {
  const params = new URLSearchParams({ limit: "20" });
  if (read === "unread") params.set("unread", "true");
  if (category !== ANY_CATEGORY) params.set("category", category);
  if (cursor) params.set("cursor", cursor);
  return `/api/notifications?${params.toString()}`;
}

/**
 * The page keeps the filters; the list underneath is keyed by them, so changing a filter starts a fresh list
 * (page one, nothing carried over) instead of patching the old one.
 */
export function NotificationsPage({ timeZone }: { timeZone: string }) {
  const [read, setRead] = useState<ReadFilter>("all");
  const [category, setCategory] = useState<string>(ANY_CATEGORY);
  const [markingAll, setMarkingAll] = useState(false);
  const [version, setVersion] = useState(0);

  async function markAllRead() {
    setMarkingAll(true);
    try {
      await apiClient("/api/notifications/read-all", { method: "POST" });
      announceNotificationsChanged();
      setVersion((current) => current + 1);
      toast.success("All notifications marked as read");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not mark them as read. Try again.");
    } finally {
      setMarkingAll(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Notifications</h1>
          <p className="text-sm text-muted-foreground">Approvals, security notices and updates for you.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={markingAll} onClick={markAllRead}>
            <CheckCheck />
            Mark all as read
          </Button>
          <Link href="/account/notifications" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <Settings />
            Settings
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={read} onValueChange={(next) => setRead(next === "unread" ? "unread" : "all")}>
          <TabsList>
            <TabsTrigger value="all">All</TabsTrigger>
            <TabsTrigger value="unread">Unread</TabsTrigger>
          </TabsList>
        </Tabs>
        <Select value={category} onValueChange={(next) => setCategory(String(next))}>
          <SelectTrigger className="w-44" aria-label="Filter by category">
            <SelectValue>{(value: string) => (value === ANY_CATEGORY ? "All categories" : (CATEGORY_LABELS[value as NotificationCategory] ?? value))}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_CATEGORY}>All categories</SelectItem>
            {NOTIFICATION_CATEGORIES.map((candidate) => (
              <SelectItem key={candidate} value={candidate}>
                {CATEGORY_LABELS[candidate]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <InboxList key={`${read}|${category}|${version}`} read={read} category={category} timeZone={timeZone} />
    </div>
  );
}

function InboxList({ read, category, timeZone }: { read: ReadFilter; category: string; timeZone: string }) {
  const router = useRouter();
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let ignore = false;
    apiClient<NotificationListResponse>(listPath(read, category, null))
      .then((response) => {
        if (ignore) return;
        setItems(response.items);
        setNextCursor(response.nextCursor);
        setError(null);
      })
      .catch((err) => {
        if (!ignore) setError(err instanceof ApiError ? err.message : "Could not load your notifications.");
      });
    return () => {
      ignore = true;
    };
  }, [read, category, attempt]);

  // The bell changed something (a notification read there): show it here too, without losing the pages loaded so far.
  useEffect(
    () =>
      onNotificationsChanged(() => {
        apiClient<NotificationListResponse>(listPath("all", ANY_CATEGORY, null))
          .then((response) => {
            const readAt = new Map(response.items.map((item) => [item.id, item.readAt]));
            setItems((current) => current?.map((item) => (readAt.has(item.id) ? { ...item, readAt: readAt.get(item.id) ?? null } : item)) ?? current);
          })
          .catch(() => undefined);
      }),
    [],
  );

  const retry = useCallback(() => {
    setError(null);
    setAttempt((current) => current + 1);
  }, []);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const response = await apiClient<NotificationListResponse>(listPath(read, category, nextCursor));
      setItems((current) => [...(current ?? []), ...response.items]);
      setNextCursor(response.nextCursor);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not load more. Try again.");
    } finally {
      setLoadingMore(false);
    }
  }

  function openItem(item: NotificationItem) {
    if (item.readAt === null) {
      setItems((current) => current?.map((candidate) => (candidate.id === item.id ? { ...candidate, readAt: new Date().toISOString() } : candidate)) ?? current);
      apiClient(`/api/notifications/${item.id}/read`, { method: "POST" })
        .then(() => announceNotificationsChanged())
        .catch(() => undefined);
    }
    router.push(destinationOf(item.link));
  }

  if (error) return <ErrorState message={error} onRetry={retry} />;
  if (items === null) return <LoadingState />;

  if (items.length === 0) {
    const onlyUnread = read === "unread" && category === ANY_CATEGORY;
    const filtered = read === "unread" || category !== ANY_CATEGORY;
    return (
      <EmptyState
        icon={BellOff}
        title={onlyUnread ? "No unread notifications" : filtered ? "Nothing matches" : "You are all caught up"}
        description={onlyUnread ? "You have read everything." : filtered ? "Try another filter." : "New notifications will appear here."}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Card className="gap-0 overflow-hidden py-0">
        <ul className="divide-y">
          {items.map((item) => (
            <li key={item.id}>
              <NotificationRow item={item} timeZone={timeZone} onOpen={openItem} className="px-4" />
            </li>
          ))}
        </ul>
      </Card>
      {nextCursor && (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
    </div>
  );
}
