"use client";

import { useState } from "react";
import { Menu } from "lucide-react";
import type { Session } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { SidebarContent } from "@/components/shell/sidebar-content";
import type { NavGroup } from "@/lib/nav-config";

export function MobileNav({ groups, session, brand }: { groups: NavGroup[]; session: Session; brand: string }) {
  const [open, setOpen] = useState(false);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button variant="ghost" size="icon" aria-label="Open menu" className="md:hidden" />}>
        <Menu className="size-4" />
      </SheetTrigger>
      <SheetContent side="left" className="w-72 gap-0 p-0">
        <SheetHeader className="h-14 shrink-0 justify-center border-b px-4 py-0">
          <SheetTitle>{brand}</SheetTitle>
        </SheetHeader>
        <SidebarContent groups={groups} session={session} onNavigate={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  );
}
