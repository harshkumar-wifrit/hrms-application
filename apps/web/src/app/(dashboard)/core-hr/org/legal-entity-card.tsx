"use client";

import { useState } from "react";
import { Building2 } from "lucide-react";
import { toast } from "sonner";
import { MONTH_NAMES, type LegalEntityItem } from "@hrms/shared";
import { StatusBadge } from "@/components/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { LegalEntityDialog } from "./legal-entity-dialog";
import { OrgUnitActions } from "./org-unit-actions";
import { OrgUnitMobileList, OrgUnitMobileRow, employeeCountText } from "./org-unit-mobile";
import { OrgUnitShell } from "./org-unit-shell";
import { useOrgUnits } from "./use-org-units";

const PATH = "/api/core-hr/legal-entities";

const byName = (a: LegalEntityItem, b: LegalEntityItem): number => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export function LegalEntityCard({ onChanged }: { onChanged: () => void }) {
  const { items, setItems, failure, reload } = useOrgUnits<LegalEntityItem>(PATH);
  // `null` while closed; `{ item: null }` is the Add form, `{ item }` is Edit.
  const [editing, setEditing] = useState<{ item: LegalEntityItem | null } | null>(null);

  function handleSaved(saved: LegalEntityItem) {
    setItems((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved].sort(byName));
    onChanged();
  }

  async function changeStatus(item: LegalEntityItem, action: "deactivate" | "reactivate") {
    try {
      const response = await apiClient<{ item: LegalEntityItem }>(`${PATH}/${item.id}/${action}`, { method: "POST" });
      handleSaved(response.item);
      toast.success(action === "deactivate" ? "Legal entity deactivated" : "Legal entity reactivated");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update. Try again.");
      // It may have gained employees (409) or vanished (404) since we loaded it.
      await reload();
    }
  }

  const activeCount = items?.filter((item) => item.status === "active").length ?? 0;

  return (
    <>
      <OrgUnitShell
        className="lg:col-span-2"
        title="Legal entities"
        description={items ? `${activeCount} active of ${items.length}` : " "}
        items={items}
        failure={failure}
        onRetry={reload}
        onAdd={() => setEditing({ item: null })}
        empty={{
          icon: Building2,
          title: "No legal entities yet",
          description: "Every employee belongs to a legal entity. Add one to get started.",
          actionLabel: "Add legal entity",
        }}
      >
        {/* Under md the columns would push Status and the actions out of reach, so rows stack instead. */}
        <OrgUnitMobileList>
          {(items ?? []).map((item) => (
            <OrgUnitMobileRow
              key={item.id}
              title={item.name}
              subtitle={item.legalName}
              meta={`Fiscal year starts ${MONTH_NAMES[item.fiscalYearStartMonth - 1]} · ${employeeCountText(item.employeeCount)}`}
              status={item.status}
              inactive={item.status === "inactive"}
              actions={
                <OrgUnitActions
                  name={item.name}
                  noun="legal entity"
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
              <TableHead>Name</TableHead>
              <TableHead>Fiscal year starts</TableHead>
              <TableHead className="text-right">Active employees</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-28" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {(items ?? []).map((item) => (
              <TableRow key={item.id} className={cn(item.status === "inactive" && "text-muted-foreground")}>
                <TableCell>
                  <div className="font-medium">{item.name}</div>
                  {item.legalName && <div className="text-xs text-muted-foreground">{item.legalName}</div>}
                </TableCell>
                <TableCell>{MONTH_NAMES[item.fiscalYearStartMonth - 1]}</TableCell>
                <TableCell className="text-right tabular-nums">{item.employeeCount}</TableCell>
                <TableCell>
                  <StatusBadge status={item.status} label={item.status === "active" ? "Active" : "Inactive"} />
                </TableCell>
                <TableCell>
                  <OrgUnitActions
                    name={item.name}
                    noun="legal entity"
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
        <LegalEntityDialog
          // Remount per target so editing A never shows B's leftover text.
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
