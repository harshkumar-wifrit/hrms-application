"use client";

import { useState } from "react";
import { Pencil, Power, PowerOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const employeeCountLabel = (count: number): string => `${count} active employee${count === 1 ? "" : "s"}`;

/**
 * Row actions for an org unit: edit, and deactivate or reactivate. These rows are never deleted. A unit
 * that active employees still use can't be deactivated — the button says why — and the API repeats the
 * rule (409), so a stale page can't get around it.
 */
export function OrgUnitActions({
  name,
  noun,
  active,
  employeeCount,
  onEdit,
  onDeactivate,
  onReactivate,
}: {
  name: string;
  noun: string;
  active: boolean;
  employeeCount: number;
  onEdit: () => void;
  onDeactivate: () => void;
  onReactivate: () => void;
}) {
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="flex justify-end gap-1">
      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${name}`} onClick={onEdit}>
        <Pencil />
      </Button>

      {!active ? (
        <Button variant="ghost" size="icon-sm" aria-label={`Reactivate ${name}`} onClick={onReactivate}>
          <Power />
        </Button>
      ) : employeeCount > 0 ? (
        // A disabled button swallows pointer events, so the tooltip hangs off a focusable wrapper instead.
        <Tooltip>
          <TooltipTrigger render={<span tabIndex={0} className="inline-flex cursor-not-allowed rounded-md" />}>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled
              aria-label={`Deactivate ${name} (in use)`}
              className="pointer-events-none"
            >
              <PowerOff />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {employeeCountLabel(employeeCount)} — move them elsewhere or mark them exited to deactivate this {noun}.
          </TooltipContent>
        </Tooltip>
      ) : (
        <Button variant="ghost" size="icon-sm" aria-label={`Deactivate ${name}`} onClick={() => setConfirming(true)}>
          <PowerOff />
        </Button>
      )}

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Deactivate {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It can no longer be chosen for employees. Nothing is deleted, and you can reactivate it at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                onDeactivate();
              }}
            >
              Deactivate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
