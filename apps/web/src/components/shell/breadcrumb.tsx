"use client";

import { usePathname } from "next/navigation";
import type { NavGroup } from "@/lib/nav-config";

export function ShellBreadcrumb({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();
  const match = groups.flatMap((group) => group.items.map((item) => ({ group, item }))).find(({ item }) => item.href === pathname);

  if (!match) return null;

  return (
    <p className="truncate text-sm text-muted-foreground">
      {match.group.label} <span className="px-1">/</span>{" "}
      <span className="font-medium text-foreground">{match.item.label}</span>
    </p>
  );
}
