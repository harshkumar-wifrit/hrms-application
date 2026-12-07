"use client";

import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RosterPage } from "../roster/roster-page";
import { RotationsTab, ShiftSettingsTab, ShiftsTab } from "../settings/shifts-tab";

type TabId = "shifts" | "roster" | "rotations" | "settings";

/**
 * Shifts & policies: four tabs. Shifts, Rotations and Settings need shift management; Roster needs attendance access.
 * A roster-only user starts on Roster. The Shifts tab is the default when the user may manage shifts.
 */
export function ShiftsPoliciesPage({ canShifts, canRoster, canAssign, requestedTab }: { canShifts: boolean; canRoster: boolean; canAssign: boolean; requestedTab?: string }) {
  const initial: TabId = requestedTab === "roster" && canRoster ? "roster" : canShifts ? "shifts" : "roster";
  const [tab, setTab] = useState<TabId>(initial);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Shifts & policies</h1>
      <Tabs value={tab} onValueChange={(next) => setTab(String(next) as TabId)}>
        <div className="overflow-x-auto">
          <TabsList variant="line">
            {canShifts && <TabsTrigger value="shifts">Shifts</TabsTrigger>}
            {canRoster && <TabsTrigger value="roster">Roster</TabsTrigger>}
            {canShifts && <TabsTrigger value="rotations">Rotations</TabsTrigger>}
            {canShifts && <TabsTrigger value="settings">Settings</TabsTrigger>}
          </TabsList>
        </div>
        {canShifts && (
          <TabsContent value="shifts" className="pt-2">
            <ShiftsTab />
          </TabsContent>
        )}
        {canRoster && (
          <TabsContent value="roster" className="pt-2">
            <RosterPage canAssign={canAssign} />
          </TabsContent>
        )}
        {canShifts && (
          <TabsContent value="rotations" className="pt-2">
            <RotationsTab />
          </TabsContent>
        )}
        {canShifts && (
          <TabsContent value="settings" className="pt-2">
            <ShiftSettingsTab />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
