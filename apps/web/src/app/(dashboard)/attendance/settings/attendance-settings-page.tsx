"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HolidaysTab } from "./holidays-tab";

export function AttendanceSettingsPage({ canConfigurePolicies }: { canConfigurePolicies: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Attendance settings</h1>
        <p className="text-sm text-muted-foreground">
          Each company configures its own holiday calendars: dates, names, which holidays are optional, how many optional holidays an employee may
          pick, who may pick them, and which branches each calendar covers.
        </p>
      </div>
      <Tabs defaultValue="holidays">
        <div className="overflow-x-auto">
          <TabsList variant="line">
            <TabsTrigger value="holidays">Holidays</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="holidays" className="pt-2">
          <HolidaysTab canConfigurePolicies={canConfigurePolicies} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
