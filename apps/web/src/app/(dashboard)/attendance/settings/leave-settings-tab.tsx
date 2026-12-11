"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { apiClient } from "@/lib/api-client";
import { PolicyDetail } from "@/app/(dashboard)/settings/policies-tab";

type LeaveType = { id: string; code: string; name: string; category: string; paid: boolean; unit: "day" | "hour"; status: "active" | "inactive" };
const categories = ["casual", "sick", "earned", "maternity", "paternity", "bereavement", "marriage", "unpaid", "floating_holiday", "other"];

export function LeaveSettingsTab() {
  const [items, setItems] = useState<LeaveType[]>([]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [form, setForm] = useState({ code: "", name: "", category: "other", paid: true, unit: "day" });
  const [editing, setEditing] = useState<LeaveType | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [deactivating, setDeactivating] = useState<LeaveType | null>(null);
  const searchParams = useSearchParams();
  const router = useRouter();
  // `?view=policies` is read on every render, so Back/Forward move between the list and the policy view.
  const policyOpen = searchParams.get("view") === "policies";
  const showPolicies = (open: boolean) => {
    const url = new URL(window.location.href);
    if (open) url.searchParams.set("view", "policies"); else url.searchParams.delete("view");
    router.push(`${url.pathname}${url.search}`, { scroll: false });
  };

  const load = async () => {
    try {
      const result = await apiClient<{ items: LeaveType[] }>("/api/settings/leave-types");
      setItems(result.items);
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Leave types could not be loaded"); }
    finally { setLoading(false); }
  };
  useEffect(() => { queueMicrotask(() => void load()); }, []);

  const save = async () => {
    setBusy(true); setError(""); setMessage("");
    try {
      if (editing) {
        await apiClient(`/api/settings/leave-types/${editing.id}`, { method: "PATCH", body: { name: form.name } });
      } else {
        await apiClient("/api/settings/leave-types", { method: "POST", body: form });
      }
      setEditing(null); setForm({ code: "", name: "", category: "other", paid: true, unit: "day" });
      setMessage("Leave type saved."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Leave type could not be saved"); }
    finally { setBusy(false); }
  };
  const toggle = async (item: LeaveType) => {
    setBusy(true); setError(""); setMessage("");
    try {
      await apiClient(`/api/settings/leave-types/${item.id}/${item.status === "active" ? "deactivate" : "activate"}`, { method: "POST" });
      setMessage(`Leave type ${item.status === "active" ? "deactivated" : "activated"}.`); setDeactivating(null); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Status could not be changed"); }
    finally { setBusy(false); }
  };
  const filtered = items.filter((item) => (!status || item.status === status) && `${item.code} ${item.name}`.toLowerCase().includes(search.toLowerCase()));

  if (policyOpen) return <PolicyDetail type="leave_rules" onBack={() => showPolicies(false)} backLabel="Leave types & policies" />;
  return <div className="space-y-6">
    <div><h2 className="text-lg font-semibold">Leave types</h2><p className="text-sm text-muted-foreground">Create the leave types your organization uses. Deactivate a type when it should no longer be offered.</p></div>
    {error && <p role="alert" className="text-sm text-destructive">{error} <Button variant="outline" onClick={() => void load()}>Retry</Button></p>}
    {message && <p role="status" className="text-sm">{message}</p>}
    <div className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="text-sm">Code<Input disabled={!!editing} value={form.code} onChange={(event) => setForm({ ...form, code: event.target.value })} /></label>
      <label className="text-sm">Leave name<Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
      <label className="text-sm">Category<select className="mt-1 w-full rounded-md border bg-background p-2" disabled={!!editing} value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>{categories.map((category) => <option key={category} value={category}>{category.replaceAll("_", " ")}</option>)}</select></label>
      <label className="text-sm">Unit<select className="mt-1 w-full rounded-md border bg-background p-2" disabled={!!editing} value={form.unit} onChange={(event) => setForm({ ...form, unit: event.target.value })}><option value="day">Days</option><option value="hour">Hours</option></select></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!!editing} checked={form.paid} onChange={(event) => setForm({ ...form, paid: event.target.checked })} />Paid leave</label>
      <div className="flex items-end gap-2"><Button disabled={busy || !form.name.trim() || (!editing && !form.code.trim())} onClick={() => void save()}>{editing ? "Save name" : "Add leave type"}</Button>{editing && <Button variant="outline" onClick={() => { setEditing(null); setForm({ code: "", name: "", category: "other", paid: true, unit: "day" }); }}>Cancel</Button>}</div>
    </div>
    <div className="flex flex-wrap gap-3"><label className="text-sm">Search<Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Code or name" /></label><label className="text-sm">Status<select className="mt-1 block rounded-md border bg-background p-2" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label></div>
    <div className="overflow-x-auto rounded-lg border"><table className="w-full text-left text-sm"><thead className="border-b bg-muted/50"><tr>{["Code", "Leave name", "Category", "Unit", "Pay", "Status", "Actions"].map((label) => <th className="p-3 font-medium" key={label}>{label}</th>)}</tr></thead><tbody>{filtered.map((item) => <tr className="border-b" key={item.id}><td className="p-3">{item.code}</td><td className="p-3">{item.name}</td><td className="p-3">{item.category.replaceAll("_", " ")}</td><td className="p-3">{item.unit}</td><td className="p-3">{item.paid ? "Paid" : "Unpaid"}</td><td className="p-3">{item.status}</td><td className="p-3"><div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => { setEditing(item); setForm({ code: item.code, name: item.name, category: item.category, paid: item.paid, unit: item.unit }); }}>Edit</Button><Button variant="outline" size="sm" disabled={busy} onClick={() => item.status === "active" ? setDeactivating(item) : void toggle(item)}>{item.status === "active" ? "Deactivate" : "Activate"}</Button></div></td></tr>)}</tbody></table>{loading ? <p className="p-4 text-sm text-muted-foreground">Loading leave types…</p> : filtered.length === 0 && <p className="p-4 text-sm text-muted-foreground">No leave types match these filters.</p>}</div>
    {deactivating && <AlertDialog open onOpenChange={(open) => !open && !busy && setDeactivating(null)}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Deactivate {deactivating.name}?</AlertDialogTitle><AlertDialogDescription>It will no longer be offered for new leave. Its policy and transaction history will remain.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel disabled={busy}>Keep active</AlertDialogCancel><Button variant="destructive" disabled={busy} onClick={() => void toggle(deactivating)}>Deactivate</Button></AlertDialogFooter></AlertDialogContent></AlertDialog>}
    <div className="rounded-lg border p-4"><h3 className="font-medium">Leave policies</h3><p className="mt-1 text-sm text-muted-foreground">Create effective-dated rules for eligibility, applications, balances and accruals.</p><Button variant="outline" className="mt-3" onClick={() => showPolicies(true)}>Manage leave policies</Button></div>
  </div>;
}
