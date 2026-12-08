"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { CircleAlert, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import {
  employeeGroupAssignmentSchema,
  employeeGroupCreateSchema,
  employeeGroupMemberEndSchema,
  employeeGroupStatusSchema,
  employeeGroupUpdateSchema,
  type EmployeeGroupEmployeeOption,
  type EmployeeGroupHistoryResponse,
  type EmployeeGroupItem,
  type EmployeeGroupMemberItem,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { FailureView } from "../failure-view";
import { useApiResource } from "../use-api-resource";
import { formatDay } from "../policy-format";

type GroupList = { items: EmployeeGroupItem[] };
type MemberList = { items: EmployeeGroupMemberItem[] };
type EmployeeOptions = { items: EmployeeGroupEmployeeOption[] };
type GroupAction = "deactivate" | "reactivate";
const EMPTY_EMPLOYEE_OPTIONS: EmployeeGroupEmployeeOption[] = [];

export function EmployeeGroupsPage({ timeZone }: { timeZone: string }) {
  const { data, failure, reload } = useApiResource<GroupList>("/api/settings/employee-groups");
  const [formGroup, setFormGroup] = useState<EmployeeGroupItem | null | undefined>(undefined);
  const [statusGroup, setStatusGroup] = useState<{ group: EmployeeGroupItem; action: GroupAction } | null>(null);
  const [assignGroup, setAssignGroup] = useState<EmployeeGroupItem | null>(null);
  const [membersGroup, setMembersGroup] = useState<EmployeeGroupItem | null>(null);
  const [historyGroup, setHistoryGroup] = useState<EmployeeGroupItem | null>(null);

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Employee Groups</h1>
        <Button onClick={() => setFormGroup(null)}>
          <Plus className="size-4" />
          Create Group
        </Button>
      </div>

      {data.items.length === 0 ? (
        <EmptyState icon={Search} title="No employee groups" description="Create a group only if you need attendance rules that differ from the company or location policy." action={{ label: "Create Group", onClick: () => setFormGroup(null) }} />
      ) : (
        <Card className="gap-0 overflow-hidden p-0">
          <div className="hidden overflow-x-auto md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Group Name</TableHead>
                  <TableHead>Members</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="min-w-72">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.items.map((group) => (
                  <GroupTableRow
                    key={group.id}
                    group={group}
                    onEdit={() => setFormGroup(group)}
                    onAssign={() => setAssignGroup(group)}
                    onMembers={() => setMembersGroup(group)}
                    onHistory={() => setHistoryGroup(group)}
                    onStatus={(action) => setStatusGroup({ group, action })}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="divide-y md:hidden">
            {data.items.map((group) => (
              <li key={group.id} className="space-y-3 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div><p className="font-medium">{group.name}</p><p className="text-xs text-muted-foreground">{group.code} · {group.memberCount} members</p></div>
                  <Badge variant={group.status === "active" ? "secondary" : "outline"}>{group.status === "active" ? "Active" : "Inactive"}</Badge>
                </div>
                <GroupActions group={group} onEdit={() => setFormGroup(group)} onAssign={() => setAssignGroup(group)} onMembers={() => setMembersGroup(group)} onHistory={() => setHistoryGroup(group)} onStatus={(action) => setStatusGroup({ group, action })} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {formGroup !== undefined && <GroupFormDialog group={formGroup} onClose={() => setFormGroup(undefined)} onSaved={reload} />}
      {statusGroup && <GroupStatusDialog group={statusGroup.group} action={statusGroup.action} onClose={() => setStatusGroup(null)} onSaved={reload} />}
      {assignGroup && <EmployeeAssignmentDialog group={assignGroup} timeZone={timeZone} onClose={() => setAssignGroup(null)} onSaved={() => { reload(); setAssignGroup(null); }} />}
      {membersGroup && <MembersDialog group={membersGroup} timeZone={timeZone} onClose={() => setMembersGroup(null)} onChanged={reload} />}
      {historyGroup && <GroupHistoryDialog group={historyGroup} onClose={() => setHistoryGroup(null)} />}
    </div>
  );
}

function GroupTableRow({ group, onEdit, onAssign, onMembers, onHistory, onStatus }: {
  group: EmployeeGroupItem;
  onEdit: () => void;
  onAssign: () => void;
  onMembers: () => void;
  onHistory: () => void;
  onStatus: (action: GroupAction) => void;
}) {
  return (
    <TableRow>
      <TableCell className="font-medium">{group.code}</TableCell>
      <TableCell>{group.name}</TableCell>
      <TableCell>{group.memberCount}</TableCell>
      <TableCell><Badge variant={group.status === "active" ? "secondary" : "outline"}>{group.status === "active" ? "Active" : "Inactive"}</Badge></TableCell>
      <TableCell><GroupActions group={group} onEdit={onEdit} onAssign={onAssign} onMembers={onMembers} onHistory={onHistory} onStatus={onStatus} /></TableCell>
    </TableRow>
  );
}

function GroupActions({ group, onEdit, onAssign, onMembers, onHistory, onStatus }: {
  group: EmployeeGroupItem;
  onEdit: () => void;
  onAssign: () => void;
  onMembers: () => void;
  onHistory: () => void;
  onStatus: (action: GroupAction) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button size="sm" variant="outline" onClick={onEdit}>Edit</Button>
      <Button size="sm" variant="outline" onClick={onAssign} disabled={group.status !== "active"}>Add Employees</Button>
      <Button size="sm" variant="outline" onClick={onMembers}>Remove Employees</Button>
      <Button size="sm" variant="ghost" onClick={onHistory}>History</Button>
      <Button size="sm" variant="ghost" onClick={() => onStatus(group.status === "active" ? "deactivate" : "reactivate")}>
        {group.status === "active" ? "Deactivate" : "Reactivate"}
      </Button>
    </div>
  );
}

function GroupFormDialog({ group, onClose, onSaved }: { group: EmployeeGroupItem | null; onClose: () => void; onSaved: () => void }) {
  const editing = group !== null;
  const [code, setCode] = useState(group?.code ?? "");
  const [name, setName] = useState(group?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const parsed = editing ? employeeGroupUpdateSchema.safeParse({ name }) : employeeGroupCreateSchema.safeParse({ code, name });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the group details."); return; }
    setBusy(true);
    try {
      if (editing) await apiClient(`/api/settings/employee-groups/${group.id}`, { method: "PATCH", body: parsed.data });
      else await apiClient(`/api/settings/employee-groups`, { method: "POST", body: parsed.data });
      toast.success(editing ? "Group updated" : "Group created");
      onSaved();
      onClose();
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "Something went wrong. Try again.");
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <DialogHeader><DialogTitle>{editing ? "Edit Group" : "Create Group"}</DialogTitle><DialogDescription>Groups are optional and separate from employee roles and designations.</DialogDescription></DialogHeader>
          {!editing && <label className="grid gap-1.5 text-sm font-medium">Code<Input value={code} onChange={(event) => setCode(event.target.value)} maxLength={30} autoFocus /></label>}
          <label className="grid gap-1.5 text-sm font-medium">Name<Input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} autoFocus={editing} /></label>
          {error && <FormError message={error} />}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : editing ? "Save" : "Create Group"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GroupStatusDialog({ group, action, onClose, onSaved }: { group: EmployeeGroupItem; action: GroupAction; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label = action === "deactivate" ? "Deactivate" : "Reactivate";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = employeeGroupStatusSchema.safeParse({ changeReason: reason });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Enter a reason."); return; }
    setError(null); setBusy(true);
    try {
      await apiClient(`/api/settings/employee-groups/${group.id}/${action}`, { method: "POST", body: parsed.data });
      toast.success(`Group ${action === "deactivate" ? "deactivated" : "reactivated"}`);
      onSaved(); onClose();
    } catch (failure) { setError(failure instanceof ApiError ? failure.message : "Something went wrong. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <form className="space-y-4" onSubmit={submit} noValidate>
          <DialogHeader><DialogTitle>{label} {group.name}?</DialogTitle><DialogDescription>Membership history stays available. Existing members keep their effective-dated group policy until their membership ends.</DialogDescription></DialogHeader>
          <label className="grid gap-1.5 text-sm font-medium">Reason<textarea className="min-h-20 rounded-md border bg-background px-3 py-2 text-sm" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></label>
          {error && <FormError message={error} />}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : label}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EmployeeAssignmentDialog({ group, timeZone, onClose, onSaved }: { group: EmployeeGroupItem; timeZone: string; onClose: () => void; onSaved: () => void }) {
  const [search, setSearch] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [branchId, setBranchId] = useState("");
  const [designationId, setDesignationId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [effectiveFrom, setEffectiveFrom] = useState(() => todayInZone(timeZone));
  const [effectiveTo, setEffectiveTo] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<{ key: string; items: EmployeeGroupEmployeeOption[]; error: string | null } | null>(null);
  const [busy, setBusy] = useState(false);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    return { key: params.toString(), url: `/api/settings/employee-groups/employee-options?${params.toString()}` };
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    apiClient<EmployeeOptions>(query.url)
      .then((result) => { if (!cancelled) setResponse({ key: query.key, items: result.items, error: null }); })
      .catch((failure) => { if (!cancelled) setResponse({ key: query.key, items: [], error: failure instanceof ApiError ? failure.message : "Could not load employees." }); });
    return () => { cancelled = true; };
  }, [query]);

  const currentResponse = response?.key === query.key ? response : null;
  const options = currentResponse?.items ?? EMPTY_EMPLOYEE_OPTIONS;
  const loading = currentResponse === null;
  const searchError = currentResponse?.error ?? null;
  const departments = useMemo(() => uniqueOptions(options, "departmentId", "departmentName"), [options]);
  const branches = useMemo(() => uniqueOptions(options, "branchId", "branchName"), [options]);
  const designations = useMemo(() => uniqueOptions(options, "designationId", "designationName"), [options]);
  const visibleOptions = options.filter((option) =>
    (!departmentId || option.departmentId === departmentId)
    && (!branchId || option.branchId === branchId)
    && (!designationId || option.designationId === designationId),
  );
  const transfers = selected.filter((id) => options.find((option) => option.id === id)?.groupId && options.find((option) => option.id === id)?.groupId !== group.id).length;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = employeeGroupAssignmentSchema.safeParse({ employeeIds: selected, effectiveFrom, effectiveTo: effectiveTo || null, changeReason: reason });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the assignment details."); return; }
    setError(null); setBusy(true);
    try {
      const result = await apiClient<{ assigned: number; transferred: number }>(`/api/settings/employee-groups/${group.id}/members`, { method: "POST", body: parsed.data });
      toast.success(`${result.assigned} ${result.assigned === 1 ? "employee assigned" : "employees assigned"}`, { description: result.transferred ? `${result.transferred} transferred from another group.` : undefined });
      onSaved();
    } catch (failure) { setError(failure instanceof ApiError ? failure.message : "Something went wrong. Try again."); }
    finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <form className="space-y-4" onSubmit={submit} noValidate>
          <DialogHeader><DialogTitle>Add Employees to {group.name}</DialogTitle><DialogDescription>Employees already in another group transfer from the selected start date.</DialogDescription></DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative sm:col-span-2"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input className="pl-9" placeholder="Search name, code or email" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
            <FilterSelect label="Department" value={departmentId} options={departments} onChange={setDepartmentId} />
            <FilterSelect label="Branch" value={branchId} options={branches} onChange={setBranchId} />
            <FilterSelect label="Designation" value={designationId} options={designations} onChange={setDesignationId} />
          </div>
          <div className="max-h-64 overflow-auto rounded-md border">
            {loading ? <p className="p-4 text-sm text-muted-foreground">Searching…</p> : searchError ? <p role="alert" className="p-4 text-sm text-destructive">{searchError}</p> : visibleOptions.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No matching employees.</p> : (
              <ul className="divide-y">
                {visibleOptions.map((option) => (
                  <li key={option.id} className="flex items-center gap-3 p-3">
                    <input type="checkbox" className="size-4 accent-primary" checked={selected.includes(option.id)} onChange={() => setSelected((current) => current.includes(option.id) ? current.filter((id) => id !== option.id) : [...current, option.id])} aria-label={`Select ${option.name}`} />
                    <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{option.name} <span className="font-normal text-muted-foreground">· {option.code}</span></p><p className="truncate text-xs text-muted-foreground">{[option.departmentName, option.branchName, option.designationName].filter(Boolean).join(" · ") || "No department, branch or designation"}</p></div>
                    {option.groupName && <Badge variant="outline">{option.groupName}</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm font-medium">Effective from<Input type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} /></label>
            <label className="grid gap-1.5 text-sm font-medium">Effective to (optional)<Input type="date" value={effectiveTo} onChange={(event) => setEffectiveTo(event.target.value)} /></label>
          </div>
          {transfers > 0 && <p className="rounded-md border border-warning/40 bg-warning-soft p-3 text-sm">{transfers} selected {transfers === 1 ? "employee is" : "employees are"} currently in another group and will transfer.</p>}
          <label className="grid gap-1.5 text-sm font-medium">Reason<textarea className="min-h-20 rounded-md border bg-background px-3 py-2 text-sm" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></label>
          {error && <FormError message={error} />}
          <DialogFooter><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy || selected.length === 0}>{busy ? "Saving…" : `Assign ${selected.length || "employees"}`}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MembersDialog({ group, timeZone, onClose, onChanged }: { group: EmployeeGroupItem; timeZone: string; onClose: () => void; onChanged: () => void }) {
  const { data, failure, reload } = useApiResource<MemberList>(`/api/settings/employee-groups/${group.id}/members`);
  const [remove, setRemove] = useState<EmployeeGroupMemberItem | null>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>Remove Employees · {group.name}</DialogTitle><DialogDescription>Ending membership keeps its historical date range.</DialogDescription></DialogHeader>
        {failure ? <FailureView failure={failure} onRetry={reload} /> : !data ? <LoadingState /> : data.items.length === 0 ? <p className="text-sm text-muted-foreground">No current members.</p> : (
          <ul className="divide-y rounded-md border">
            {data.items.map((member) => <li key={member.membershipId} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <div><p className="text-sm font-medium">{member.employeeName} · {member.employeeCode}</p><p className="text-xs text-muted-foreground">{[member.departmentName, member.branchName].filter(Boolean).join(" · ") || ""} · From {formatDay(member.effectiveFrom)}{member.effectiveTo ? ` to ${formatDay(member.effectiveTo)}` : ""}</p></div>
              <Button size="sm" variant="outline" onClick={() => setRemove(member)}>Remove</Button>
            </li>)}
          </ul>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
      {remove && <RemoveMemberDialog member={remove} group={group} timeZone={timeZone} onClose={() => setRemove(null)} onSaved={() => { setRemove(null); reload(); onChanged(); }} />}
    </Dialog>
  );
}

function RemoveMemberDialog({ member, group, timeZone, onClose, onSaved }: { member: EmployeeGroupMemberItem; group: EmployeeGroupItem; timeZone: string; onClose: () => void; onSaved: () => void }) {
  const [effectiveFrom, setEffectiveFrom] = useState(() => todayInZone(timeZone));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = employeeGroupMemberEndSchema.safeParse({ effectiveFrom, changeReason: reason });
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the end date and reason."); return; }
    setBusy(true); setError(null);
    try {
      await apiClient(`/api/settings/employee-groups/${group.id}/members/${member.membershipId}/end`, { method: "POST", body: parsed.data });
      toast.success(`${member.employeeName} removed from ${group.name}`);
      onSaved();
    } catch (failure) { setError(failure instanceof ApiError ? failure.message : "Something went wrong. Try again."); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={(open) => !open && !busy && onClose()}><DialogContent>
    <form className="space-y-4" onSubmit={submit} noValidate>
      <DialogHeader><DialogTitle>Remove {member.employeeName}?</DialogTitle><DialogDescription>Membership ends on the day before the selected date. Earlier dates stay in history.</DialogDescription></DialogHeader>
      <label className="grid gap-1.5 text-sm font-medium">Remove from<Input type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} /></label>
      <label className="grid gap-1.5 text-sm font-medium">Reason<textarea className="min-h-20 rounded-md border bg-background px-3 py-2 text-sm" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} /></label>
      {error && <FormError message={error} />}
      <DialogFooter><Button type="button" variant="outline" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Remove Employee"}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

function GroupHistoryDialog({ group, onClose }: { group: EmployeeGroupItem; onClose: () => void }) {
  const { data, failure, reload } = useApiResource<EmployeeGroupHistoryResponse>(`/api/settings/employee-groups/${group.id}/history`);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{group.name} History</DialogTitle><DialogDescription>Membership ranges and audited changes.</DialogDescription></DialogHeader>
        {failure ? <FailureView failure={failure} onRetry={reload} /> : !data ? <LoadingState /> : (
          <div className="space-y-4">
            <section className="space-y-2"><h3 className="text-sm font-semibold">Memberships</h3>{data.memberships.length === 0 ? <p className="text-sm text-muted-foreground">No membership history.</p> : <ul className="divide-y rounded-md border">{data.memberships.map((member) => <li key={member.membershipId} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"><span>{member.employeeName} · {member.employeeCode}</span><span className="text-muted-foreground">{formatDay(member.effectiveFrom)} – {member.effectiveTo ? formatDay(member.effectiveTo) : "No end date"} · {member.state}</span></li>)}</ul>}</section>
            <section className="space-y-2"><h3 className="text-sm font-semibold">Audit</h3>{data.audit.length === 0 ? <p className="text-sm text-muted-foreground">No audit events.</p> : <ul className="divide-y rounded-md border">{data.audit.map((item) => <li key={item.id} className="space-y-1 p-3 text-sm"><p className="font-medium">{item.action.replaceAll("_", " ")} · {item.actor}</p><p className="text-xs text-muted-foreground">{formatDay(item.createdAt.slice(0, 10))}{item.reason ? ` · ${item.reason}` : ""}</p></li>)}</ul>}</section>
          </div>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: Array<{ id: string; name: string }>; onChange: (value: string) => void }) {
  return <div className="grid gap-1 text-xs text-muted-foreground"><span>{label}</span><Select value={value || "all"} onValueChange={(next) => onChange(String(next) === "all" ? "" : String(next))}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">All {label.toLowerCase()}s</SelectItem>{options.map((option) => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}</SelectContent></Select></div>;
}

function uniqueOptions(items: EmployeeGroupEmployeeOption[], idKey: "departmentId" | "branchId" | "designationId", nameKey: "departmentName" | "branchName" | "designationName"): Array<{ id: string; name: string }> {
  const options = new Map<string, string>();
  for (const item of items) {
    const id = item[idKey];
    const name = item[nameKey];
    if (id && name) options.set(id, name);
  }
  return [...options].map(([id, name]) => ({ id, name })).sort((left, right) => left.name.localeCompare(right.name));
}

function todayInZone(timeZone: string): string {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}

function FormError({ message }: { message: string }) {
  return <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm text-destructive"><CircleAlert className="mt-0.5 size-4 shrink-0" /><p>{message}</p></div>;
}
