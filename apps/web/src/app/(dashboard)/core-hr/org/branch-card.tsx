"use client";

import { Fragment, useMemo, useState } from "react";
import { MapPin } from "lucide-react";
import { toast } from "sonner";
import type { BranchItem, LegalEntityItem } from "@hrms/shared";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { BranchDialog } from "./branch-dialog";
import { OrgUnitActions } from "./org-unit-actions";
import { OrgUnitMobileGroup, OrgUnitMobileList, OrgUnitMobileRow, employeeCountText } from "./org-unit-mobile";
import { OrgUnitShell } from "./org-unit-shell";
import { useOrgUnits } from "./use-org-units";

const PATH = "/api/core-hr/branches";
const ENTITIES_PATH = "/api/core-hr/legal-entities";

const compare = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base" });

type Group = { entity: BranchItem["legalEntity"]; branches: BranchItem[] };

/** Branches grouped under their legal entity, groups and branches both alphabetical. */
function groupByEntity(items: BranchItem[]): Group[] {
  const groups = new Map<string, Group>();
  for (const branch of items) {
    const group = groups.get(branch.legalEntity.id) ?? { entity: branch.legalEntity, branches: [] };
    group.branches.push(branch);
    groups.set(branch.legalEntity.id, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, branches: [...group.branches].sort((a, b) => compare(a.name, b.name)) }))
    .sort((a, b) => compare(a.entity.name, b.entity.name));
}

/** `refreshKey` changes when a legal entity was added or edited, so grouped names and the entity choices stay current. */
export function BranchCard({ refreshKey }: { refreshKey: number }) {
  const branches = useOrgUnits<BranchItem>(PATH, refreshKey);
  const entities = useOrgUnits<LegalEntityItem>(ENTITIES_PATH, refreshKey);
  const [editing, setEditing] = useState<{ item: BranchItem | null } | null>(null);

  const groups = useMemo(() => groupByEntity(branches.items ?? []), [branches.items]);
  const activeEntities = useMemo(
    () => (entities.items ?? []).filter((entity) => entity.status === "active").sort((a, b) => compare(a.name, b.name)),
    [entities.items],
  );
  // Branches cannot be added until the legal entities are known (and there is at least one to put them under).
  const canAdd = entities.items !== null && activeEntities.length > 0;

  async function changeStatus(item: BranchItem, action: "deactivate" | "reactivate") {
    try {
      const response = await apiClient<{ item: BranchItem }>(`${PATH}/${item.id}/${action}`, { method: "POST" });
      branches.setItems((current) => (current ?? []).map((existing) => (existing.id === item.id ? response.item : existing)));
      toast.success(action === "deactivate" ? "Branch deactivated" : "Branch reactivated");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update. Try again.");
      await branches.reload();
    }
  }

  function handleSaved(saved: BranchItem) {
    branches.setItems((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved]);
  }

  return (
    <>
      <OrgUnitShell
        className="lg:col-span-2"
        title="Branches"
        description={branches.items ? `${branches.items.length} across ${groups.length} legal ${groups.length === 1 ? "entity" : "entities"}` : " "}
        items={branches.items}
        failure={branches.failure}
        onRetry={branches.reload}
        onAdd={() => setEditing({ item: null })}
        addDisabled={!canAdd}
        empty={{
          icon: MapPin,
          title: "No branches yet",
          description: canAdd
            ? "Add a branch to record where each legal entity's employees work."
            : "Add an active legal entity first — a branch belongs to one.",
          actionLabel: "Add branch",
        }}
      >
        {/* Under md the columns would push Status and the actions out of reach, so rows stack instead. */}
        <OrgUnitMobileList>
          {groups.map((group) => (
            <Fragment key={group.entity.id}>
              <OrgUnitMobileGroup>
                {group.entity.name} · {group.branches.length} {group.branches.length === 1 ? "branch" : "branches"}
              </OrgUnitMobileGroup>
              {group.branches.map((branch) => (
                <OrgUnitMobileRow
                  key={branch.id}
                  title={branch.name}
                  code={branch.code}
                  subtitle={branch.address}
                  meta={employeeCountText(branch.employeeCount)}
                  status={branch.status}
                  inactive={branch.status === "inactive"}
                  actions={
                    <OrgUnitActions
                      name={branch.name}
                      noun="branch"
                      active={branch.status === "active"}
                      employeeCount={branch.employeeCount}
                      onEdit={() => setEditing({ item: branch })}
                      onDeactivate={() => void changeStatus(branch, "deactivate")}
                      onReactivate={() => void changeStatus(branch, "reactivate")}
                    />
                  }
                />
              ))}
            </Fragment>
          ))}
        </OrgUnitMobileList>

        <Table className="hidden md:table">
          <TableHeader>
            <TableRow>
              <TableHead>Branch</TableHead>
              <TableHead>Address</TableHead>
              <TableHead className="text-right">Active employees</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="w-28" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((group) => (
              <Fragment key={group.entity.id}>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableCell colSpan={5} className="py-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {group.entity.name}
                    <Badge variant="outline" className="ml-2 align-middle normal-case">
                      {group.branches.length} {group.branches.length === 1 ? "branch" : "branches"}
                    </Badge>
                  </TableCell>
                </TableRow>
                {group.branches.map((branch) => (
                  <TableRow key={branch.id} className={cn(branch.status === "inactive" && "text-muted-foreground")}>
                    <TableCell>
                      <span className="font-medium">{branch.name}</span>
                      {branch.code && <span className="ml-2 font-mono text-xs text-muted-foreground">{branch.code}</span>}
                    </TableCell>
                    <TableCell className="max-w-64 truncate text-muted-foreground">{branch.address ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{branch.employeeCount}</TableCell>
                    <TableCell>
                      <StatusBadge status={branch.status} label={branch.status === "active" ? "Active" : "Inactive"} />
                    </TableCell>
                    <TableCell>
                      <OrgUnitActions
                        name={branch.name}
                        noun="branch"
                        active={branch.status === "active"}
                        employeeCount={branch.employeeCount}
                        onEdit={() => setEditing({ item: branch })}
                        onDeactivate={() => void changeStatus(branch, "deactivate")}
                        onReactivate={() => void changeStatus(branch, "reactivate")}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </OrgUnitShell>

      {/* Outside the shell: it only renders its children when the list is non-empty, and Add must work on an empty one. */}
      {editing && (
        <BranchDialog
          key={editing.item?.id ?? "add"}
          item={editing.item}
          entities={activeEntities}
          onClose={() => setEditing(null)}
          onSaved={handleSaved}
          onGone={() => void branches.reload()}
        />
      )}
    </>
  );
}
