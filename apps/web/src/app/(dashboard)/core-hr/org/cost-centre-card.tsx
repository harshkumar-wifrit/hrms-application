"use client";

import { useState } from "react";
import { Landmark } from "lucide-react";
import { toast } from "sonner";
import type { CostCentreItem } from "@hrms/shared";
import { StatusBadge } from "@/components/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { CostCentreDialog } from "./cost-centre-dialog";
import { OrgUnitActions } from "./org-unit-actions";
import { OrgUnitMobileList, OrgUnitMobileRow, employeeCountText } from "./org-unit-mobile";
import { OrgUnitShell } from "./org-unit-shell";
import { useOrgUnits } from "./use-org-units";

const PATH = "/api/core-hr/cost-centres";

const byCode = (a: CostCentreItem, b: CostCentreItem): number => a.code.localeCompare(b.code, undefined, { sensitivity: "base" });

export function CostCentreCard() {
  const { items, setItems, failure, reload } = useOrgUnits<CostCentreItem>(PATH);
  const [editing, setEditing] = useState<{ item: CostCentreItem | null } | null>(null);

  function handleSaved(saved: CostCentreItem) {
    setItems((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved].sort(byCode));
  }

  async function changeStatus(item: CostCentreItem, action: "deactivate" | "reactivate") {
    try {
      const response = await apiClient<{ item: CostCentreItem }>(`${PATH}/${item.id}/${action}`, { method: "POST" });
      handleSaved(response.item);
      toast.success(action === "deactivate" ? "Cost centre deactivated" : "Cost centre reactivated");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update. Try again.");
      await reload();
    }
  }

  return (
    <>
      <OrgUnitShell
        className="lg:col-span-2"
        title="Cost centres"
        description={items ? `${items.length} ${items.length === 1 ? "cost centre" : "cost centres"}` : " "}
        items={items}
        failure={failure}
        onRetry={reload}
        onAdd={() => setEditing({ item: null })}
        empty={{
          icon: Landmark,
          title: "No cost centres yet",
          description: "Add cost centres to group employees for cost reporting.",
          actionLabel: "Add cost centre",
        }}
      >
        {/* Under md the columns would push Status and the actions out of reach, so rows stack instead. */}
        <OrgUnitMobileList>
          {(items ?? []).map((item) => (
            <OrgUnitMobileRow
              key={item.id}
              title={item.name}
              code={item.code}
              meta={employeeCountText(item.employeeCount)}
              status={item.status}
              inactive={item.status === "inactive"}
              actions={
                <OrgUnitActions
                  name={`${item.code} ${item.name}`}
                  noun="cost centre"
                  active={item.status === "active"}
                  employeeCount={item.employeeCount}
                  onEdit={() => setEditing({ item })}
                  onDeactivate={() => void changeStatus(item, "deactivate")}
                  onReactivate={() => void changeStatus(item, "reactivate")}
                />
              }
            />
          ))}
        </OrgUnitMobileList>

        <Table className="hidden md:table">
          <TableHeader>
            <TableRow>
              <TableHead>Code</TableHead>
              <TableHead>Name</TableHead>
              <TableHead className="text-right">Active employees</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-28" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(items ?? []).map((item) => (
              <TableRow key={item.id} className={cn(item.status === "inactive" && "text-muted-foreground")}>
                <TableCell className="font-mono text-sm">{item.code}</TableCell>
                <TableCell className="font-medium">{item.name}</TableCell>
                <TableCell className="text-right tabular-nums">{item.employeeCount}</TableCell>
                <TableCell>
                  <StatusBadge status={item.status} label={item.status === "active" ? "Active" : "Inactive"} />
                </TableCell>
                <TableCell>
                  <OrgUnitActions
                    name={`${item.code} ${item.name}`}
                    noun="cost centre"
                    active={item.status === "active"}
                    employeeCount={item.employeeCount}
                    onEdit={() => setEditing({ item })}
                    onDeactivate={() => void changeStatus(item, "deactivate")}
                    onReactivate={() => void changeStatus(item, "reactivate")}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </OrgUnitShell>

      {/* Outside the shell: it only renders its children when the list is non-empty, and Add must work on an empty one. */}
      {editing && (
        <CostCentreDialog
          key={editing.item?.id ?? "add"}
          item={editing.item}
          onClose={() => setEditing(null)}
          onSaved={handleSaved}
          onGone={() => void reload()}
        />
      )}
    </>
  );
}
