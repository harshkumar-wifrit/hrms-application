"use client";

import { useMemo, useState } from "react";
import { MailPlus, MoreHorizontal, Search, Users } from "lucide-react";
import { toast } from "sonner";
import { UserStatus, type SettingsUser, type SettingsUsersResponse, type UserRoleChip } from "@hrms/shared";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ResetMfaDialog } from "@/components/mfa/reset-mfa-dialog";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { initialsOf, formatDateTime } from "../core-hr/employees/[id]/employee-format";
import { DisableUserDialog } from "./disable-user-dialog";
import { FailureView } from "./failure-view";
import { InviteUserDialog } from "./invite-user-dialog";
import { ManageRolesDialog } from "./manage-roles-dialog";
import { RevokeSessionsDialog } from "./revoke-sessions-dialog";
import { ALL_ROLES, assignableMainRoles, canDisableUser, matchesUser, roleFilterOptions, scopeTarget } from "./settings-format";
import { UserPermissionsSheet } from "./user-permissions-sheet";
import { useApiResource } from "./use-api-resource";

const STATUS_LABELS: Record<UserStatus, string> = {
  active: "Active",
  invited: "Invited",
  disabled: "Disabled",
};

/** Every role the person holds. A role limited to part of the company says which part, so two chips of the same role are told apart. */
function RoleChips({ roles }: { roles: UserRoleChip[] }) {
  if (roles.length === 0) return <span className="text-sm text-muted-foreground">No roles</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {roles.map((role) => (
        <li key={role.id}>
          <Badge variant={role.roleCode === "super_admin" ? "default" : "secondary"} className="h-auto min-h-5 whitespace-normal" title={role.scope ?? undefined}>
            {role.roleName}
            {role.scope && <span className="font-normal opacity-80"> · {scopeTarget(role.scope)}</span>}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function UserIdentity({ user, isSelf }: { user: SettingsUser; isSelf: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar size="sm">
        <AvatarFallback>{initialsOf(user.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <div className="truncate font-medium">
          {user.name}
          {isSelf && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
        </div>
        <div className="truncate text-xs text-muted-foreground">{user.email}</div>
      </div>
    </div>
  );
}

function LinkedEmployee({ user }: { user: SettingsUser }) {
  return user.employee ? (
    <span className="font-mono text-xs">{user.employee.code}</span>
  ) : (
    <span className="text-muted-foreground" title="A login with no employee record">
      —
    </span>
  );
}

function LastSignIn({ user, timeZone }: { user: SettingsUser; timeZone: string }) {
  return user.lastSignIn ? (
    <>{formatDateTime(user.lastSignIn, timeZone)}</>
  ) : (
    <span className="text-muted-foreground">Never</span>
  );
}

/** Resend for invited users, and the manage-roles / disable menu — never offered on your own row or a disabled user. */
function UserActions({
  user,
  isSelf,
  canManageUsers,
  canAssignRoles,
  canManageRoles,
  canDisable,
  onPermissions,
  onManageRoles,
  onDisable,
  onResend,
  onRevokeSessions,
  onResetMfa,
}: {
  user: SettingsUser;
  isSelf: boolean;
  /** `settings:manage` — Disable. */
  canManageUsers: boolean;
  /** `role:assign` — Manage roles. */
  canAssignRoles: boolean;
  /** `role:manage` — User permissions (spec 78). */
  canManageRoles: boolean;
  /** Whether this admin may disable this user (fix 09: someone who administers roles needs more than `settings:manage`). */
  canDisable: boolean;
  onPermissions: (user: SettingsUser) => void;
  onManageRoles: (user: SettingsUser) => void;
  onDisable: (user: SettingsUser) => void;
  onResend: (user: SettingsUser) => void;
  onRevokeSessions: (user: SettingsUser) => void;
  onResetMfa: (user: SettingsUser) => void;
}) {
  // PLT-004: the server says per person whether the viewer may change them; a protected administrator beyond the viewer's
  // authority offers no action here. The API refuses the same writes regardless.
  const may = user.canAdminister === true;
  const showMenu = !isSelf && user.status !== UserStatus.Disabled && may && (canAssignRoles || canManageUsers || canManageRoles);

  return (
    <div className="flex shrink-0 items-center justify-end gap-1">
      {user.status === UserStatus.Invited && canManageUsers && (
        <Button variant="ghost" size="sm" onClick={() => onResend(user)}>
          Resend
        </Button>
      )}
      {showMenu && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${user.name}`} />}>
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {/* Spec 78: immediately above Manage roles. The API re-checks authority on every read and write. */}
            {canManageRoles && may && <DropdownMenuItem onClick={() => onPermissions(user)}>User permissions</DropdownMenuItem>}
            {canAssignRoles && may && <DropdownMenuItem onClick={() => onManageRoles(user)}>Manage roles</DropdownMenuItem>}
            {(canAssignRoles || canManageRoles) && canManageUsers && may && <DropdownMenuSeparator />}
            {canManageUsers && may && user.status === UserStatus.Active && (
              <DropdownMenuItem onClick={() => onRevokeSessions(user)}>Sign out of all devices</DropdownMenuItem>
            )}
            {canManageUsers && may && user.mfaEnrolled && (
              <DropdownMenuItem onClick={() => onResetMfa(user)}>Reset two-factor authentication</DropdownMenuItem>
            )}
            {canDisable && (
              <DropdownMenuItem variant="destructive" onClick={() => onDisable(user)}>
                Disable user
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export function UsersTab({
  currentUserId,
  timeZone,
  canManageUsers,
  canAssignRoles,
  canManageRoles,
}: {
  currentUserId: string;
  timeZone: string;
  canManageUsers: boolean;
  canAssignRoles: boolean;
  /** `role:manage` — needed to give or take a main role that manages roles, or to disable someone who does (fix 09). */
  canManageRoles: boolean;
}) {
  const { data, failure, reload } = useApiResource<SettingsUsersResponse>("/api/settings/users");
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<string>(ALL_ROLES);
  const [inviting, setInviting] = useState(false);
  // The id, not the user: the dialog reads the person from the reloaded list, so each change shows up in it.
  const [managingId, setManagingId] = useState<string | null>(null);
  const [permissionsFor, setPermissionsFor] = useState<SettingsUser | null>(null);
  const [disabling, setDisabling] = useState<SettingsUser | null>(null);
  const [revoking, setRevoking] = useState<SettingsUser | null>(null);
  const [resettingMfa, setResettingMfa] = useState<SettingsUser | null>(null);

  async function resendInvite(user: SettingsUser) {
    try {
      await apiClient(`/api/settings/users/${user.id}/resend-invite`, { method: "POST" });
      toast.success(`Invite sent to ${user.email}`, { description: "The link in the earlier email no longer works." });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      reload();
    }
  }

  const visible = useMemo(
    () => (data?.items ?? []).filter((user) => matchesUser(user, search, roleFilter)),
    [data, search, roleFilter],
  );

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;

  const managing = data.items.find((user) => user.id === managingId) ?? null;
  const roleOptions = roleFilterOptions(data.items);

  return (
    <Card className="gap-0 py-0">
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <div className="relative w-full sm:w-60">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search users"
            aria-label="Search users"
            className="pl-8"
          />
        </div>
        <Select value={roleFilter} onValueChange={(next) => setRoleFilter(String(next))}>
          <SelectTrigger className="w-40" aria-label="Filter by role">
            <SelectValue>{(value: string) => (value === ALL_ROLES ? "All roles" : (roleOptions.find((role) => role.id === value)?.name ?? "All roles"))}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_ROLES}>All roles</SelectItem>
            {roleOptions.map((role) => (
              <SelectItem key={role.id} value={role.id}>
                {role.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="grow" />
        {/* An invite gives the new login a role, so it needs role:assign too (fix 09). */}
        {canManageUsers && canAssignRoles && (
          <Button size="sm" onClick={() => setInviting(true)}>
            <MailPlus /> Invite user
          </Button>
        )}
      </div>

      {visible.length === 0 ? (
        <EmptyState
          icon={Users}
          title={data.items.length === 0 ? "No users yet" : "No users match"}
          description={
            data.items.length === 0
              ? "Invite the first person who needs to sign in."
              : "Try a different search or role."
          }
        />
      ) : (
        <>
          {/* Narrow screens: one block per user, so status and the actions menu are never off-screen. */}
          <ul className="divide-y md:hidden">
            {visible.map((user) => {
              const isSelf = user.id === currentUserId;
              return (
                <li key={user.id} className="space-y-3 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <UserIdentity user={user} isSelf={isSelf} />
                    <UserActions
                      user={user}
                      isSelf={isSelf}
                      canManageUsers={canManageUsers}
                      canAssignRoles={canAssignRoles}
                      canManageRoles={canManageRoles}
                      canDisable={canDisableUser(user, { canManageUsers })}
                      onPermissions={setPermissionsFor}
                      onManageRoles={(target) => setManagingId(target.id)}
                      onDisable={setDisabling}
                      onResend={resendInvite}
                      onRevokeSessions={setRevoking}
                      onResetMfa={setResettingMfa}
                    />
                  </div>
                  <div className="space-y-2">
                    <RoleChips roles={user.roles} />
                    <StatusBadge status={user.status} label={STATUS_LABELS[user.status]} />
                  </div>
                  <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Linked employee</dt>
                    <dd>
                      <LinkedEmployee user={user} />
                    </dd>
                    <dt className="text-muted-foreground">Last sign-in</dt>
                    <dd className="tabular-nums">
                      <LastSignIn user={user} timeZone={timeZone} />
                    </dd>
                  </dl>
                </li>
              );
            })}
          </ul>

          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Roles</TableHead>
                  <TableHead>Linked employee</TableHead>
                  <TableHead>Last sign-in</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-24" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((user) => {
                  const isSelf = user.id === currentUserId;
                  return (
                    <TableRow key={user.id}>
                      <TableCell>
                        <UserIdentity user={user} isSelf={isSelf} />
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        <RoleChips roles={user.roles} />
                      </TableCell>
                      <TableCell>
                        <LinkedEmployee user={user} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        <LastSignIn user={user} timeZone={timeZone} />
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={user.status} label={STATUS_LABELS[user.status]} />
                      </TableCell>
                      <TableCell className="text-right">
                        <UserActions
                          user={user}
                          isSelf={isSelf}
                          canManageUsers={canManageUsers}
                          canAssignRoles={canAssignRoles}
                          canManageRoles={canManageRoles}
                          canDisable={canDisableUser(user, { canManageUsers })}
                          onPermissions={setPermissionsFor}
                          onManageRoles={(target) => setManagingId(target.id)}
                          onDisable={setDisabling}
                          onResend={resendInvite}
                          onRevokeSessions={setRevoking}
                      onResetMfa={setResettingMfa}
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      <p className="border-t p-3 text-xs text-muted-foreground">
        A user is a login. An employee is an HR record — most users are linked to one, but a login (an external
        accountant, say) does not need to be.
      </p>

      {inviting && <InviteUserDialog roleOptions={assignableMainRoles(canManageRoles)} onClose={() => setInviting(false)} onSaved={reload} />}
      {managing && (
        <ManageRolesDialog
          user={managing}
          canChangeMainRole={canManageUsers && canAssignRoles && managing.canAdminister === true}
          mainRoleOptions={assignableMainRoles(canManageRoles)}
          onClose={() => setManagingId(null)}
          onChanged={reload}
        />
      )}
      {permissionsFor && (
        <UserPermissionsSheet user={permissionsFor} timeZone={timeZone} onClose={() => setPermissionsFor(null)} onSaved={reload} />
      )}
      {disabling && <DisableUserDialog user={disabling} onClose={() => setDisabling(null)} onSaved={reload} />}
      {revoking && <RevokeSessionsDialog user={revoking} onClose={() => setRevoking(null)} />}
      {resettingMfa && (
        <ResetMfaDialog
          name={resettingMfa.name}
          endpoint={`/api/settings/users/${resettingMfa.id}/mfa/reset`}
          onClose={() => setResettingMfa(null)}
          onDone={reload}
        />
      )}
    </Card>
  );
}
