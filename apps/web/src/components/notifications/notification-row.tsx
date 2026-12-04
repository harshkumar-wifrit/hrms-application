"use client";

import type { LucideIcon } from "lucide-react";
import { Bell, ClipboardCheck, ScrollText, ShieldCheck, Wallet } from "lucide-react";
import type { NotificationCategory, NotificationItem } from "@hrms/shared";
import { cn } from "@/lib/utils";
import { CATEGORY_LABELS, formatRelativeTime } from "./notification-format";

const CATEGORY_ICONS: Record<NotificationCategory, LucideIcon> = {
  security: ShieldCheck,
  approval: ClipboardCheck,
  payroll: Wallet,
  policy: ScrollText,
  general: Bell,
};

/**
 * One notification, as a button: opening it marks it read and goes to what it is about. Unread ones are marked
 * by a dot and a tinted background — and said aloud for screen readers, since colour alone is not a signal.
 */
export function NotificationRow({
  item,
  timeZone,
  onOpen,
  className,
}: {
  item: NotificationItem;
  timeZone: string;
  onOpen: (item: NotificationItem) => void;
  className?: string;
}) {
  const unread = item.readAt === null;
  const Icon = CATEGORY_ICONS[item.category];

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      className={cn(
        "flex w-full min-w-0 items-start gap-3 px-3 py-3 text-left outline-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
        unread && "bg-muted/50",
        className,
      )}
    >
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground" aria-hidden="true">
        <Icon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-start justify-between gap-2">
          <span className={cn("min-w-0 text-sm", unread ? "font-semibold" : "font-medium")}>
            {unread && <span className="sr-only">Unread. </span>}
            {item.title}
          </span>
          {unread && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />}
        </span>
        <span className="line-clamp-2 text-sm text-muted-foreground">{item.body}</span>
        <span className="text-xs text-muted-foreground">
          {CATEGORY_LABELS[item.category]} · {formatRelativeTime(item.createdAt, timeZone)}
        </span>
      </span>
    </button>
  );
}
