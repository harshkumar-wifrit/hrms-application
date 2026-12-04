"use client";

import { useState } from "react";
import Link from "next/link";
import { Copy, KeyRound, MoreHorizontal, Pencil, Power, ShieldCheck } from "lucide-react";
import type { RolesMatrixResponse, TenantRole } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, LoadingState } from "@/components/states";
import { FailureView } from "./failure-view";
import { RoleGrantsSheet } from "./role-grants-sheet";
import { CloneRoleDialog, RoleMfaDialog, RoleStatusDialog } from "./role-dialogs";
import { useApiResource } from "./use-api-resource";

const STATUS_LABELS: Record<TenantRole["status"], string> = { active: "Active", inactive: "Inactive" };

type RoleAction = { kind: "edit" | "clone" | "mfa" | "deactivate" | "reactivate"; role: TenantRole };

function RoleName({ role, roles }: { role: TenantRole; roles: readonly TenantRole[] }) {
  // A custom role says which template it started from, by that template's name in this company.
  const basedOn = role.basedOn ? (roles.find((candidate) => candidate.code === role.basedOn)?.name ?? role.basedOn) : null;
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{role.name}</span>
        <Badge variant={role.isSystem ? "secondary" : "outline"}>{role.isSystem ? "Template" : "Custom"}</Badge>
        {role.requiresMfa && (
          <Badge variant="outline" title="Holders must sign in with a second factor">
            2FA required
          </Badge>
        )}
      </div>
      {basedOn && <p className="text-xs text-muted-foreground">Based on {basedOn}</p>}
    </div>
  );
}

function RoleActions({ role, onAction }: { role: TenantRole; onAction: (action: RoleAction) => void }) {
  const inUse = role.userCount > 0;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${role.name}`} />}>
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onAction({ kind: "edit", role })}>
          <Pencil /> Edit permissions
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAction({ kind: "clone", role })}>
          <Copy /> Clone
        </DropdownMenuItem>
        {/* Super Admin, Payroll Admin and copies of them always require it; saying so here saves a trip to the error. */}
        <DropdownMenuItem disabled={role.mfaMandatory} onClick={() => onAction({ kind: "mfa", role })}>
          <KeyRound /> {role.mfaMandatory ? "Two-factor sign-in (always required)" : role.requiresMfa ? "Stop requiring two-factor sign-in" : "Require two-factor sign-in"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {role.status === "active" ? (
          // Held roles can't be deactivated; saying so here saves a trip to the error.
          <DropdownMenuItem variant="destructive" disabled={inUse} onClick={() => onAction({ kind: "deactivate", role })}>
            <Power /> {inUse ? `Deactivate (${role.userCount} ${role.userCount === 1 ? "user holds" : "users hold"} it)` : "Deactivate"}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onClick={() => onAction({ kind: "reactivate", role })}>
            <Power /> Reactivate
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The company's roles: the 13 templates it started with plus any it has cloned. Edit what a role grants
 * (with a summary of the change and a reason before anything is saved), clone, and deactivate — never delete.
 * Every action is also checked on the server; this screen only offers what is allowed.
 */
export function RolesTab() {
  const { data, failure, reload } = useApiResource<RolesMatrixResponse>("/api/settings/roles");
  const [action, setAction] = useState<RoleAction | null>(null);

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;

  const close = () => setAction(null);

  return (
    <Card className="min-w-0 gap-0 py-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b p-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          A person can hold several roles and gets the widest of what they give. Changes apply on each person&apos;s
          next request, and every one is recorded with its reason.
        </p>
        <Link href="/settings/access-review" className={buttonVariants({ variant: "outline", size: "sm" })}>
          <ShieldCheck /> Access review
        </Link>
      </div>

      {data.roles.length === 0 ? (
        <EmptyState icon={ShieldCheck} title="No roles" description="Roles appear here once the company has them." />
      ) : (
        <>
          {/* Narrow screens: one block per role, so the status and the actions menu are never off-screen. */}
          <ul className="divide-y md:hidden">
            {data.roles.map((role) => (
              <li key={role.id} className="space-y-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <RoleName role={role} roles={data.roles} />
                  <RoleActions role={role} onAction={setAction} />
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <StatusBadge status={role.status} label={STATUS_LABELS[role.status]} />
                  <span>
                    {role.userCount} {role.userCount === 1 ? "user" : "users"}
                  </span>
                </div>
              </li>
            ))}
          </ul>

          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Users</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.roles.map((role) => (
                  <TableRow key={role.id}>
                    <TableCell>
                      <RoleName role={role} roles={data.roles} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={role.status} label={STATUS_LABELS[role.status]} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{role.userCount}</TableCell>
                    <TableCell className="text-right">
                      <RoleActions role={role} onAction={setAction} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      {action?.kind === "edit" && <RoleGrantsSheet role={action.role} rows={data.rows} onClose={close} onSaved={reload} />}
      {action?.kind === "clone" && <CloneRoleDialog role={action.role} onClose={close} onSaved={reload} />}
      {action?.kind === "mfa" && <RoleMfaDialog role={action.role} onClose={close} onSaved={reload} />}
      {(action?.kind === "deactivate" || action?.kind === "reactivate") && (
        <RoleStatusDialog role={action.role} action={action.kind} onClose={close} onSaved={reload} />
      )}
    </Card>
  );
}
