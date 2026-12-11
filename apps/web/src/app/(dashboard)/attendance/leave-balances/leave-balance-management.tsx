"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { LeaveBalances, type Balance } from "@/app/(dashboard)/ess/leave/leave-balances";
import { EmployeeImport } from "@/app/(dashboard)/core-hr/import/employee-import";
import { apiClient, ApiError } from "@/lib/api-client";

type Employee = { id: string; code: string; name: string };
const ZERO = BigInt(0);
const ONE = BigInt(1);
const HUNDRED = BigInt(100);
const centsOf = (value: string): bigint => {
  const sign = value.startsWith("-") ? BigInt(-1) : ONE;
  const [whole = "0", fractional = ""] = value.replace(/^-/, "").split(".");
  return sign * (BigInt(whole) * HUNDRED + BigInt((fractional + "00").slice(0, 2)));
};
const amountOf = (cents: bigint): string => `${cents < ZERO ? "-" : ""}${(cents < ZERO ? -cents : cents) / HUNDRED}.${String((cents < ZERO ? -cents : cents) % HUNDRED).padStart(2, "0")}`;

export function LeaveBalanceManagement({ canAdjust, initialBatchId }: { canAdjust: boolean; initialBatchId?: string }) {
  const [search, setSearch] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [revision, setRevision] = useState(0);
  const employees = useApiResource<{ items: Employee[] }>(`/api/leave/employees?q=${encodeURIComponent(search)}`);
  // Only the chosen employee's balances feed the adjustment form. Nothing is requested before a choice: the page is
  // administrative, and the organization owner (no employee record) has no own balances to fall back on.
  const balances = useApiResource<{ items: Balance[] }>(employeeId ? `/api/leave/employees/${encodeURIComponent(employeeId)}/balances?revision=${revision}` : null);
  const [leaveTypeId, setLeaveTypeId] = useState("");
  const [direction, setDirection] = useState<"credit" | "debit">("credit");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const chosen = balances.data?.items.find((item) => item.leaveTypeId === leaveTypeId);
  const estimate = chosen && /^(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(quantity)
    ? amountOf(centsOf(chosen.balance) + (direction === "credit" ? ONE : BigInt(-1)) * centsOf(quantity))
    : null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!employeeId || !leaveTypeId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      await apiClient("/api/leave/adjustments", { method: "POST", body: { employeeId, leaveTypeId, direction, quantity, reason, idempotencyKey: key } });
      setMessage("Adjustment posted."); setQuantity(""); setReason(""); setKey(crypto.randomUUID());
      setRevision((value) => value + 1);
      balances.reload();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Adjustment could not be posted. Retry the same submission.");
    } finally { setBusy(false); }
  };

  // The dashboard shell already provides the page's <main> landmark.
  return <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
    <header><h1 className="text-2xl font-semibold">Leave balances</h1><p className="text-sm text-muted-foreground">View balances and ledger entries for employees in your scope.</p></header>
    <Tabs defaultValue={initialBatchId && canAdjust ? "imports" : "balances"}>
      <div className="max-w-full overflow-x-auto pb-2">
        <TabsList variant="line" aria-label="Leave balance views"><TabsTrigger value="balances">Balances and adjustments</TabsTrigger>{canAdjust && <TabsTrigger value="imports">Opening balance import</TabsTrigger>}</TabsList>
      </div>
      {canAdjust && <p className="text-xs text-muted-foreground sm:hidden">Swipe or scroll sideways to see both tabs.</p>}
      <TabsContent value="balances" className="space-y-5 pt-4">
        <div className="space-y-2"><label htmlFor="leave-employee-search" className="text-sm font-medium">Search employees</label>
          <Input id="leave-employee-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or code" />
          {employees.failure && <p role="alert" className="text-sm text-destructive">Employees could not be loaded.</p>}
          <label htmlFor="leave-employee" className="sr-only">Employee</label>
          <select id="leave-employee" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={employeeId}
            onChange={(event) => { setEmployeeId(event.target.value); setLeaveTypeId(""); }}>
            <option value="">Choose an employee</option>{employees.data?.items.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}
          </select>
        </div>
        {employeeId && <LeaveBalances key={`${employeeId}:${revision}`} employeeId={employeeId} canOpenImport={canAdjust} />}
        {canAdjust && employeeId && <form onSubmit={(event) => void submit(event)} className="space-y-4 rounded-lg border p-4" aria-label="Manual leave adjustment">
          <h2 className="text-lg font-semibold">Manual adjustment</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label htmlFor="leave-adjust-type" className="block text-sm font-medium">Leave type</label><select id="leave-adjust-type" required value={leaveTypeId}
              onChange={(event) => setLeaveTypeId(event.target.value)} className="mt-1 w-full rounded-md border bg-background px-3 py-2">
              <option value="">Choose a leave type</option>{balances.data?.items.filter((item) => item.status === "active").map((item) => <option key={item.leaveTypeId} value={item.leaveTypeId}>{item.name} ({item.unit})</option>)}</select></div>
            <div><label htmlFor="leave-adjust-direction" className="block text-sm font-medium">Direction</label><select id="leave-adjust-direction" value={direction}
              onChange={(event) => setDirection(event.target.value as "credit" | "debit")} className="mt-1 w-full rounded-md border bg-background px-3 py-2"><option value="credit">Credit</option><option value="debit">Debit</option></select></div>
            <div><label htmlFor="leave-adjust-quantity" className="block text-sm font-medium">Quantity {chosen ? `(${chosen.unit}s)` : ""}</label><Input id="leave-adjust-quantity" required inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} placeholder="1.75" /></div>
            <div><label htmlFor="leave-adjust-reason" className="block text-sm font-medium">Reason</label><Input id="leave-adjust-reason" required value={reason} onChange={(event) => setReason(event.target.value)} maxLength={2000} /></div>
          </div>
          {chosen && <p className="text-sm text-muted-foreground">Current ledger balance: {chosen.balance} {chosen.unit}s. Estimated result: {estimate === null ? "Enter a quantity" : `${estimate} ${chosen.unit}s`}. The server checks the applicable policy when you submit.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{message && <p role="status" className="text-sm text-emerald-700">{message}</p>}
          <Button type="submit" disabled={busy || !leaveTypeId} aria-busy={busy}>{busy ? "Posting…" : "Post adjustment"}</Button>
        </form>}
      </TabsContent>
      {canAdjust && <TabsContent value="imports"><EmployeeImport leaveOpening initialBatchId={initialBatchId} /></TabsContent>}
    </Tabs>
  </div>;
}
