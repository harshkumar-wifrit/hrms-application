"use client";

import { useSearchParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RosterPage } from "../roster/roster-page";
import { RotationsTab, ShiftSettingsTab, ShiftsTab } from "../settings/shifts-tab";
import { resolveShiftPolicyTab, type ShiftPolicyTab } from "./shift-policy-tab";

/**
 * Shifts & policies: four tabs. Shifts, Rotations and Settings need shift management; Roster needs attendance access.
 * The open tab is `?tab=` in the address bar, so the sidebar, Back/Forward and a refresh all agree with the screen.
 */
export function ShiftsPoliciesPage({ canShifts, canRoster, canAssign }: { canShifts: boolean; canRoster: boolean; canAssign: boolean }) {
  const searchParams = useSearchParams();
  const tab = resolveShiftPolicyTab(searchParams.get("tab"), { canShifts, canRoster });

  // pushState (Next syncs it into the router) so the sidebar re-renders at once and Back steps back through the tabs.
  const openTab = (next: ShiftPolicyTab) => {
    window.history.pushState(window.history.state, "", `/attendance/policies?tab=${next}`);
  };

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Shifts & policies</h1>
      <Tabs value={tab} onValueChange={(next) => openTab(String(next) as ShiftPolicyTab)}>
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
