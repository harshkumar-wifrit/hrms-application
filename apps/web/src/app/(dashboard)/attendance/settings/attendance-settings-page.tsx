"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HolidaysTab } from "./holidays-tab";
import { LocationSettingsTab } from "./location-settings-tab";
import { LeaveSettingsTab } from "./leave-settings-tab";

export function AttendanceSettingsPage({ canConfigurePolicies, canManageLocation, canViewHolidays, canManageLeave }: { canConfigurePolicies: boolean; canManageLocation: boolean; canViewHolidays: boolean; canManageLeave: boolean }) {
  const firstTab = canViewHolidays ? "holidays" : canManageLeave ? "leave" : "location";
  // The address bar (`?tab=`) is the only record of the open tab: it is read on every render, so Back/Forward and
  // in-page changes both move the screen. A tab the user cannot open falls back to the first one.
  const searchParams = useSearchParams();
  const router = useRouter();
  const requested = searchParams.get("tab");
  const tab = (requested === "leave" && canManageLeave) || (requested === "holidays" && canViewHolidays) || (requested === "location" && canManageLocation) ? requested : firstTab;
  // router.push keeps Back/Forward stepping through tabs; the screen follows the URL it writes.
  const changeTab = (value: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    router.push(`${url.pathname}${url.search}`, { scroll: false });
  };
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Attendance settings</h1>
        <p className="text-sm text-muted-foreground">Configure holiday calendars and attendance location privacy.</p>
      </div>
      <Tabs value={tab} onValueChange={changeTab}>
        <div className="overflow-x-auto">
          <TabsList variant="line">
            {canViewHolidays && <TabsTrigger value="holidays">Holidays</TabsTrigger>}
            {canManageLocation && <TabsTrigger value="location">Location & notices</TabsTrigger>}
            {canManageLeave && <TabsTrigger value="leave">Leave types & policies</TabsTrigger>}
          </TabsList>
        </div>
        {canViewHolidays && <TabsContent value="holidays" className="pt-2">
          <HolidaysTab canConfigurePolicies={canConfigurePolicies} />
        </TabsContent>}
        {canManageLocation && <TabsContent value="location" className="pt-2"><LocationSettingsTab /></TabsContent>}
        {canManageLeave && <TabsContent value="leave" className="pt-2"><LeaveSettingsTab /></TabsContent>}
      </Tabs>
    </div>
  );
}
