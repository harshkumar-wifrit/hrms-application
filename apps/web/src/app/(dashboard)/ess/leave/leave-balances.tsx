"use client";

import { useState } from "react";
import Link from "next/link";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "@/components/states";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";

export type Balance = { leaveTypeId: string; code: string; name: string; unit: "day" | "hour"; status: string;
  opening: string; credited: string; taken: string; adjusted: string; balance: string; reserved: string;
  overdraftAllowance: string | null; available: string | null; spendableAvailable: string | null; expiring: string | null; usabilityNotice?: string | null };
export type LedgerItem = { id: string; effectiveDate: string; kind: string; amount: string; reason: string;
  sourceType: string; sourceId: string;
  leaveType: { code: string; name: string; unit: string } };
type LedgerPage = { items: LedgerItem[]; total: number; page: number; pageSize: number };

export function LeaveBalances({ employeeId, canOpenImport = false }: { employeeId?: string; canOpenImport?: boolean }) {
  const base = employeeId ? `/api/leave/employees/${encodeURIComponent(employeeId)}` : "/api/leave/me";
  const balances = useApiResource<{ items: Balance[] }>(`${base}/balances`);
  const [selected, setSelected] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const selectedType = selected ?? balances.data?.items[0]?.leaveTypeId ?? null;
  const ledger = useApiResource<LedgerPage>(selectedType ? `${base}/ledger?leaveTypeId=${encodeURIComponent(selectedType)}&page=${page}` : `${base}/ledger?page=${page}`);

  if (balances.failure?.kind === "forbidden") return <ForbiddenState />;
  if (balances.failure?.kind === "error") return <ErrorState message={balances.failure.message} onRetry={balances.reload} />;
  if (!balances.data) return <LoadingState count={3} />;
  if (!balances.data.items.length) return <EmptyState icon={BookOpen} title="No leave balances yet" description="Leave types and policies will appear here when configured." />;

  const item = balances.data.items.find((entry) => entry.leaveTypeId === selectedType) ?? balances.data.items[0]!;
  const unit = (amount: string) => `${amount} ${item.unit}${amount === "1.00" ? "" : "s"}`;
  return <section className="space-y-5" aria-label="Leave balances">
    <div className="flex flex-wrap gap-2" role="group" aria-label="Leave types">
      {balances.data.items.map((entry) => <Button key={entry.leaveTypeId} type="button" variant={item.leaveTypeId === entry.leaveTypeId ? "default" : "outline"}
        aria-pressed={item.leaveTypeId === entry.leaveTypeId} onClick={() => { setSelected(entry.leaveTypeId); setPage(1); }}>
        {entry.name} · {entry.usabilityNotice ? "Use restricted" : entry.spendableAvailable === null ? "Policy unavailable" : `${entry.spendableAvailable} ${entry.unit}${entry.spendableAvailable === "1.00" ? "" : "s"}`}
      </Button>)}
    </div>
    <div className="rounded-lg border p-4">
      <h2 className="text-lg font-semibold">{item.name}{item.status === "inactive" ? " (inactive)" : ""}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{item.available === null || item.overdraftAllowance === null ? "Current availability is unavailable because no active policy applies." :
        `Calculated available ${unit(item.available)} = ledger ${unit(item.balance)} − reserved ${unit(item.reserved)} + overdraft ${unit(item.overdraftAllowance)}.`}</p>
      {item.usabilityNotice && <p className="mt-2 text-sm text-amber-700">{item.usabilityNotice}</p>}
      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {([ ["Opening", item.opening], ["Credited", item.credited], ["Taken", item.taken], ["Adjusted", item.adjusted],
          ["Ledger balance", item.balance], ["Reserved", item.reserved], ["Overdraft", item.overdraftAllowance ?? "Unavailable"],
          ["Expiring", item.expiring ?? "Unavailable"] ] as const).map(([label, value]) =>
          <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value === "Unavailable" ? value : unit(value)}</dd></div>)}
      </dl>
    </div>
    <div className="space-y-3">
      <h3 className="text-base font-semibold">Ledger history</h3>
      {ledger.failure?.kind === "forbidden" ? <ForbiddenState /> : ledger.failure?.kind === "error" ?
        <ErrorState message={ledger.failure.message} onRetry={ledger.reload} /> : !ledger.data ? <LoadingState count={2} /> :
        ledger.data.items.length === 0 ? <p className="text-sm text-muted-foreground">No ledger entries for this leave type.</p> :
        <ul className="divide-y rounded-lg border">{ledger.data.items.map((entry) => <li key={entry.id} className="flex flex-col gap-1 p-3 sm:flex-row sm:justify-between">
          <div><p className="font-medium">{entry.kind.replaceAll("_", " ")}</p><p className="text-sm text-muted-foreground">{entry.effectiveDate.slice(0, 10)} · {entry.reason}</p>
            {canOpenImport && entry.sourceType === "import_batch" && <Link className="text-sm underline" href={`/attendance/leave-balances?batch=${encodeURIComponent(entry.sourceId)}`}>View import source</Link>}</div>
          <strong className="tabular-nums">{Number(entry.amount) > 0 ? "+" : ""}{entry.amount} {item.unit}{entry.amount === "1.00" ? "" : "s"}</strong>
        </li>)}</ul>}
      {ledger.data && ledger.data.total > ledger.data.pageSize && <div className="flex items-center gap-3">
        <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
        <span className="text-sm">Page {page}</span>
        <Button variant="outline" disabled={page * ledger.data.pageSize >= ledger.data.total} onClick={() => setPage(page + 1)}>Next</Button>
      </div>}
    </div>
  </section>;
}
