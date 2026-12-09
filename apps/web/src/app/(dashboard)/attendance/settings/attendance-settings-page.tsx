"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HolidaysTab } from "./holidays-tab";
import { LocationSettingsTab } from "./location-settings-tab";

export function AttendanceSettingsPage({ canConfigurePolicies, canManageLocation, canViewHolidays }: { canConfigurePolicies: boolean; canManageLocation: boolean; canViewHolidays: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Attendance settings</h1>
        <p className="text-sm text-muted-foreground">Configure holiday calendars and attendance location privacy.</p>
      </div>
      <Tabs defaultValue={canViewHolidays ? "holidays" : "location"}>
        <div className="overflow-x-auto">
          <TabsList variant="line">
            {canViewHolidays && <TabsTrigger value="holidays">Holidays</TabsTrigger>}
            {canManageLocation && <TabsTrigger value="location">Location & notices</TabsTrigger>}
          </TabsList>
        </div>
        {canViewHolidays && <TabsContent value="holidays" className="pt-2">
          <HolidaysTab canConfigurePolicies={canConfigurePolicies} />
        </TabsContent>}
        {canManageLocation && <TabsContent value="location" className="pt-2"><LocationSettingsTab /></TabsContent>}
      </Tabs>
    </div>
  );
}
