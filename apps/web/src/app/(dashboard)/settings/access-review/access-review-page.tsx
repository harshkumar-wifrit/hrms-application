"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, ShieldCheck, ShieldOff } from "lucide-react";
import type { AccessReviewItem, AccessReviewOverrideItem, AccessReviewResponse } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, LoadingState } from "@/components/states";
import { formatDateTime } from "../../core-hr/employees/[id]/employee-format";
import { FailureView } from "../failure-view";
import { useApiResource } from "../use-api-resource";
import { ConfirmAccessDialog, OverrideReviewDialog, RevokeAccessDialog } from "./access-review-dialogs";

type Action = { kind: "confirm" | "revoke"; item: AccessReviewItem };
type OverrideAction = { kind: "confirm" | "revoke"; item: AccessReviewOverrideItem };

/** Spec 78 §13: active individual overrides — every active Allow and Deny (RBAC-OVR-1). */
function OverrideSection({
  items,
  timeZone,
  currentUserId,
  onAction,
}: {
  items: AccessReviewOverrideItem[];
  timeZone: string;
  currentUserId: string;
  onAction: (action: OverrideAction) => void;
}) {
  if (items.length === 0) return null;
  return (
    <Card className="min-w-0 gap-0 py-0">
      <div className="border-b p-3">
        <h2 className="font-semibold">Individual permissions</h2>
        <p className="text-sm text-muted-foreground">Permissions set for one person on top of their roles.</p>
      </div>
      <ul className="divide-y">
        {items.map((item) => {
          const isSelf = item.userId === currentUserId;
          return (
            <li key={item.id} className="flex flex-col gap-3 p-3 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="truncate font-medium">
                  {item.userName}
                  {isSelf && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                </p>
                <p className="truncate text-xs text-muted-foreground">{item.userEmail}</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={item.effect === "deny" ? "destructive" : "secondary"}>{item.effect === "deny" ? "Deny" : "Allow"}</Badge>
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {item.permission}
                  </Badge>
                  {item.scope && <span className="text-xs text-muted-foreground">{item.target ?? item.scope}</span>}
                </div>
                <p className="text-xs text-muted-foreground">
                  Set by {item.createdBy} on <span className="tabular-nums">{formatDateTime(item.createdAt, timeZone)}</span>: “{item.reason}”
                </p>
                <p className="text-xs text-muted-foreground">
                  Last confirmed:{" "}
                  {item.lastConfirmedAt ? (
                    <>
                      <span className="tabular-nums">{formatDateTime(item.lastConfirmedAt, timeZone)}</span>
                      {item.lastConfirmedBy && ` by ${item.lastConfirmedBy}`}
                    </>
                  ) : (
                    "Never"
                  )}
                </p>
              </div>
              {isSelf ? (
                <span className="text-xs text-muted-foreground">Another Super Admin reviews yours</span>
              ) : (
                <div className="flex shrink-0 items-center gap-1">
                  <Button variant="outline" size="sm" onClick={() => onAction({ kind: "confirm", item })}>
                    <CheckCircle2 /> Confirm
                  </Button>
                  <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => onAction({ kind: "revoke", item })}>
                    <ShieldOff /> Revoke
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Person({ item, isSelf }: { item: AccessReviewItem; isSelf: boolean }) {
  return (
    <div className="min-w-0">
      <p className="truncate font-medium">
        {item.userName}
        {isSelf && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
      </p>
      <p className="truncate text-xs text-muted-foreground">{item.userEmail}</p>
    </div>
  );
}

function RoleAndScope({ item }: { item: AccessReviewItem }) {
  return (
    <div className="min-w-0">
      <p className="font-medium">{item.roleName}</p>
      {item.scope && <p className="text-xs text-muted-foreground">{item.scope}</p>}
    </div>
  );
}

function Permissions({ permissions }: { permissions: string[] }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {permissions.map((permission) => (
        <li key={permission}>
          <Badge variant="outline" className="font-mono text-[11px]">
            {permission}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function LastConfirmed({ item, timeZone }: { item: AccessReviewItem; timeZone: string }) {
  if (!item.lastConfirmedAt) return <span className="text-muted-foreground">Never</span>;
  return (
    <span>
      <span className="tabular-nums">{formatDateTime(item.lastConfirmedAt, timeZone)}</span>
      {item.lastConfirmedBy && <span className="block text-xs text-muted-foreground">by {item.lastConfirmedBy}</span>}
    </span>
  );
}

function Actions({ item, isSelf, onAction }: { item: AccessReviewItem; isSelf: boolean; onAction: (action: Action) => void }) {
  // You can't review your own access; the server refuses it too.
  if (isSelf) return <span className="text-xs text-muted-foreground">Another Super Admin reviews yours</span>;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button variant="outline" size="sm" onClick={() => onAction({ kind: "confirm", item })}>
        <CheckCircle2 /> Confirm
      </Button>
      <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => onAction({ kind: "revoke", item })}>
        <ShieldOff /> Revoke
      </Button>
    </div>
  );
}

/**
 * Who holds a role that can change access, read the audit trail, export data or (later) run payroll — one
 * row per role assignment, those never confirmed first. Confirm says it is still right; Revoke takes it away
 * (with a reason). Both are audited. A manual review for now; reminders arrive with scheduled jobs.
 */
export function AccessReviewPage({ timeZone, currentUserId }: { timeZone: string; currentUserId: string }) {
  const { data, failure, reload } = useApiResource<AccessReviewResponse>("/api/settings/access-review");
  const [action, setAction] = useState<Action | null>(null);
  const [overrideAction, setOverrideAction] = useState<OverrideAction | null>(null);

  return (
    <div className="flex flex-col gap-6">
      <div className="space-y-2">
        <Link href="/settings" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Back to settings
        </Link>
        <div>
          <h1 className="text-2xl font-semibold">Access review</h1>
          <p className="text-sm text-muted-foreground">
            People whose roles can change access, read the audit log, export data or handle payroll. Confirm what is still
            right and revoke what is not.
          </p>
        </div>
      </div>

      {failure ? (
        <FailureView failure={failure} onRetry={reload} />
      ) : !data ? (
        <LoadingState />
      ) : data.items.length === 0 && data.overrides.length === 0 ? (
        <Card className="py-0">
          <EmptyState
            icon={ShieldCheck}
            title="Nothing to review"
            description="Nobody holds a role with sensitive access right now."
          />
        </Card>
      ) : data.items.length === 0 ? null : (
        <Card className="min-w-0 gap-0 py-0">
          {/* Narrow screens: one block per assignment, so the actions are never off-screen. */}
          <ul className="divide-y md:hidden">
            {data.items.map((item) => {
              const isSelf = item.userId === currentUserId;
              return (
                <li key={item.id} className="space-y-3 p-3">
                  <Person item={item} isSelf={isSelf} />
                  <RoleAndScope item={item} />
                  <Permissions permissions={item.sensitivePermissions} />
                  <dl className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Granted</dt>
                    <dd>
                      <span className="tabular-nums">{formatDateTime(item.grantedAt, timeZone)}</span> by {item.grantedBy}
                    </dd>
                    <dt className="text-muted-foreground">Last confirmed</dt>
                    <dd>
                      <LastConfirmed item={item} timeZone={timeZone} />
                    </dd>
                  </dl>
                  <Actions item={item} isSelf={isSelf} onAction={setAction} />
                </li>
              );
            })}
          </ul>

          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Sensitive access</TableHead>
                  <TableHead>Granted</TableHead>
                  <TableHead>Last confirmed</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((item) => {
                  const isSelf = item.userId === currentUserId;
                  return (
                    <TableRow key={item.id}>
                      <TableCell className="align-top">
                        <Person item={item} isSelf={isSelf} />
                      </TableCell>
                      <TableCell className="align-top whitespace-normal">
                        <RoleAndScope item={item} />
                      </TableCell>
                      <TableCell className="max-w-64 align-top whitespace-normal">
                        <Permissions permissions={item.sensitivePermissions} />
                      </TableCell>
                      <TableCell className="align-top whitespace-normal text-sm">
                        <span className="tabular-nums">{formatDateTime(item.grantedAt, timeZone)}</span>
                        <span className="block text-xs text-muted-foreground">by {item.grantedBy}</span>
                      </TableCell>
                      <TableCell className="align-top whitespace-normal text-sm">
                        <LastConfirmed item={item} timeZone={timeZone} />
                      </TableCell>
                      <TableCell className="align-top text-right whitespace-normal">
                        <Actions item={item} isSelf={isSelf} onAction={setAction} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}

      {data && <OverrideSection items={data.overrides} timeZone={timeZone} currentUserId={currentUserId} onAction={setOverrideAction} />}
      {overrideAction && (
        <OverrideReviewDialog item={overrideAction.item} kind={overrideAction.kind} onClose={() => setOverrideAction(null)} onDone={reload} />
      )}
      {action?.kind === "confirm" && <ConfirmAccessDialog item={action.item} onClose={() => setAction(null)} onDone={reload} />}
      {action?.kind === "revoke" && <RevokeAccessDialog item={action.item} onClose={() => setAction(null)} onDone={reload} />}
    </div>
  );
}
