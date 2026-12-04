"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, BellOff } from "lucide-react";
import type { NotificationItem, NotificationListResponse, NotificationUnreadCountResponse } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { badgeText, destinationOf } from "./notification-format";
import { announceNotificationsChanged, onNotificationsChanged } from "./notification-events";
import { NotificationRow } from "./notification-row";

const POPOVER_ITEMS = 8;
const COUNT_REFRESH_MS = 60_000;

/**
 * The topbar bell (spec 30): an unread badge that refreshes every minute, on focus, and whenever the inbox page
 * changes something; and a popover with the latest notifications. Clicking one marks it read and opens what it is
 * about. The list is read when the popover opens, not before — most page views never open it.
 */
export function NotificationBell({ timeZone }: { timeZone: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The change listener below lives for the component's whole life, so it reads the open state from a ref.
  const openRef = useRef(false);

  const refreshCount = useCallback(() => {
    apiClient<NotificationUnreadCountResponse>("/api/notifications/unread-count")
      .then((response) => setUnread(response.count))
      // A failed badge refresh is not worth interrupting anyone: it keeps the last number and tries again.
      .catch(() => undefined);
  }, []);

  const loadItems = useCallback(() => {
    setError(null);
    apiClient<NotificationListResponse>(`/api/notifications?limit=${POPOVER_ITEMS}`)
      .then((response) => setItems(response.items))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load your notifications."));
  }, []);

  useEffect(() => {
    refreshCount();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refreshCount();
    }, COUNT_REFRESH_MS);
    const onFocus = () => refreshCount();
    window.addEventListener("focus", onFocus);
    // The list reloads only if the popover is open; a closed popover loads it afresh when it opens.
    const unsubscribe = onNotificationsChanged(() => {
      refreshCount();
      if (openRef.current) loadItems();
    });

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      unsubscribe();
    };
  }, [refreshCount, loadItems]);

  function changeOpen(next: boolean) {
    openRef.current = next;
    setOpen(next);
  }

  function handleOpenChange(next: boolean) {
    changeOpen(next);
    if (next) {
      loadItems();
      refreshCount();
    }
  }

  function openItem(item: NotificationItem) {
    changeOpen(false);
    if (item.readAt === null) {
      setItems((current) => current?.map((candidate) => (candidate.id === item.id ? { ...candidate, readAt: new Date().toISOString() } : candidate)) ?? current);
      setUnread((count) => Math.max(0, count - 1));
      apiClient(`/api/notifications/${item.id}/read`, { method: "POST" })
        .then(() => announceNotificationsChanged())
        .catch(() => refreshCount());
    }
    router.push(destinationOf(item.link));
  }

  function markAllRead() {
    setItems((current) => current?.map((candidate) => ({ ...candidate, readAt: candidate.readAt ?? new Date().toISOString() })) ?? current);
    setUnread(0);
    apiClient("/api/notifications/read-all", { method: "POST" })
      .then(() => announceNotificationsChanged())
      .catch(() => {
        refreshCount();
        loadItems();
      });
  }

  const badge = badgeText(unread);

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon" className="relative" aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} />
        }
      >
        <Bell />
        {badge && (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] leading-4 font-semibold text-primary-foreground tabular-nums"
          >
            {badge}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] gap-0 p-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <p className="text-sm font-medium">Notifications</p>
          <Button variant="ghost" size="sm" disabled={unread === 0} onClick={markAllRead}>
            Mark all read
          </Button>
        </div>

        <div className="max-h-[min(26rem,70vh)] overflow-y-auto">
          {error ? (
            <ErrorState message={error} onRetry={loadItems} className="m-3 border-0 py-8" />
          ) : items === null ? (
            <div className="flex flex-col gap-3 p-3" aria-busy="true" aria-label="Loading notifications">
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex gap-3">
                  <Skeleton className="size-8 shrink-0 rounded-lg" />
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-3 w-full" />
                  </div>
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
              <div className="grid size-10 place-items-center rounded-xl bg-muted">
                <BellOff className="size-5 text-muted-foreground" />
              </div>
              <p className="text-sm font-medium">You are all caught up</p>
              <p className="text-sm text-muted-foreground">New notifications will appear here.</p>
            </div>
          ) : (
            <ul className="divide-y">
              {items.map((item) => (
                <li key={item.id}>
                  <NotificationRow item={item} timeZone={timeZone} onOpen={openItem} />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-sm">
          <Link href="/notifications" onClick={() => changeOpen(false)} className="font-medium underline-offset-4 hover:underline">
            View all
          </Link>
          <Link href="/account/notifications" onClick={() => changeOpen(false)} className="text-muted-foreground underline-offset-4 hover:underline">
            Notification settings
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
