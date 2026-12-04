"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Download, History } from "lucide-react";
import { toast } from "sonner";
import type { SettingsAuditEntry, SettingsAuditOptionsResponse, SettingsAuditResponse } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, LoadingState } from "@/components/states";
import { ApiError, apiDownload } from "@/lib/api-client";
import { Changes } from "../core-hr/employees/[id]/audit-tab";
import { formatDateTime } from "../core-hr/employees/[id]/employee-format";
import { FailureView } from "./failure-view";
import { ANY, NO_AUDIT_FILTERS, auditExportPath, auditPath, hasAuditFilters, type AuditFilters } from "./settings-format";
import { useApiResource } from "./use-api-resource";

/** Why a change was made — recorded on role administration rows (spec 26). */
function Reason({ reason }: { reason: string }) {
  return (
    <p className="mt-1 text-sm">
      <span className="text-muted-foreground">Reason: </span>
      {reason}
    </p>
  );
}

/** "web · 203.0.113.7" — where the change came from; rows written before spec 28 have neither. */
function Origin({ entry }: { entry: SettingsAuditEntry }) {
  if (!entry.source && !entry.ip) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex flex-col text-xs" title={entry.userAgent ?? undefined}>
      {entry.source && <Badge variant="secondary" className="w-fit">{entry.source}</Badge>}
      {entry.ip && <span className="mt-1 break-all tabular-nums text-muted-foreground">{entry.ip}</span>}
    </span>
  );
}

/** A text filter that applies on Enter or when the box loses focus, so typing does not fire a request per key. */
function TextFilter({
  label,
  value,
  placeholder,
  className,
  onCommit,
}: {
  label: string;
  value: string;
  placeholder: string;
  className: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  // Follow the applied value when "Clear filters" resets it from outside.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setDraft(value);
  }

  const commit = () => {
    if (draft.trim() !== value) onCommit(draft.trim());
  };

  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <Input
        value={draft}
        placeholder={placeholder}
        className={className}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
      />
    </label>
  );
}

/** The tenant's audit log — this tenant's rows only, newest first, filtered on the server. Read-only for everyone. */
export function AuditTab({ timeZone, canExport }: { timeZone: string; canExport: boolean }) {
  const [filters, setFilters] = useState<AuditFilters>(NO_AUDIT_FILTERS);
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);

  const options = useApiResource<SettingsAuditOptionsResponse>("/api/settings/audit/options");
  const log = useApiResource<SettingsAuditResponse>(auditPath(filters, page));

  function changeFilter(next: Partial<AuditFilters>) {
    setFilters((current) => ({ ...current, ...next }));
    setPage(1);
  }

  async function exportCsv() {
    setExporting(true);
    try {
      const { blob, fileName } = await apiDownload(auditExportPath(filters));
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      URL.revokeObjectURL(url);
      toast.success("Audit log exported");
    } catch (error) {
      // The server's own words: "This export has 80,000 rows; the limit is 50,000. Narrow the date range…".
      toast.error(error instanceof ApiError ? error.message : "Could not export the audit log. Try again.");
    } finally {
      setExporting(false);
    }
  }

  const failure = log.failure ?? options.failure;
  if (failure) {
    return (
      <FailureView
        failure={failure}
        onRetry={() => {
          log.reload();
          options.reload();
        }}
      />
    );
  }
  if (!log.data) return <LoadingState />;

  const { items, total, pageSize } = log.data;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const hasFilters = hasAuditFilters(filters);

  return (
    <Card className="gap-0 py-0">
      <div className="flex flex-wrap items-end gap-2 border-b p-3">
        <Select value={filters.actorUserId} onValueChange={(next) => changeFilter({ actorUserId: String(next) })}>
          <SelectTrigger className="w-44" aria-label="Filter by actor">
            <SelectValue>
              {(value: string) =>
                value === ANY ? "Anyone" : (options.data?.actors.find((actor) => actor.id === value)?.name ?? "Anyone")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Anyone</SelectItem>
            {options.data?.actors.map((actor) => (
              <SelectItem key={actor.id} value={actor.id}>
                {actor.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filters.action} onValueChange={(next) => changeFilter({ action: String(next) })}>
          <SelectTrigger className="w-48" aria-label="Filter by action">
            <SelectValue>{(value: string) => (value === ANY ? "All actions" : value)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All actions</SelectItem>
            {options.data?.actions.map((action) => (
              <SelectItem key={action} value={action}>
                {action}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filters.recordType} onValueChange={(next) => changeFilter({ recordType: String(next) })}>
          <SelectTrigger className="w-48" aria-label="Filter by record type">
            <SelectValue>
              {(value: string) =>
                value === ANY ? "All record types" : (options.data?.recordTypes.find((type) => type.type === value)?.label ?? value)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All record types</SelectItem>
            {options.data?.recordTypes.map((type) => (
              <SelectItem key={type.type} value={type.type}>
                {type.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filters.source} onValueChange={(next) => changeFilter({ source: String(next) })}>
          <SelectTrigger className="w-36" aria-label="Filter by source">
            <SelectValue>{(value: string) => (value === ANY ? "Any source" : value)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Any source</SelectItem>
            {options.data?.sources.map((source) => (
              <SelectItem key={source} value={source}>
                {source}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <TextFilter label="Record id" value={filters.recordId} placeholder="Exact id" className="w-40" onCommit={(recordId) => changeFilter({ recordId })} />
        <TextFilter label="IP address" value={filters.ip} placeholder="Exact address" className="w-40" onCommit={(ip) => changeFilter({ ip })} />

        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          From
          <Input
            type="date"
            value={filters.from}
            max={filters.to || undefined}
            onChange={(event) => changeFilter({ from: event.target.value })}
            className="w-40"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          To
          <Input
            type="date"
            value={filters.to}
            min={filters.from || undefined}
            onChange={(event) => changeFilter({ to: event.target.value })}
            className="w-40"
          />
        </label>

        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={() => changeFilter(NO_AUDIT_FILTERS)}>
            Clear filters
          </Button>
        )}

        {canExport && (
          <Button variant="outline" size="sm" className="ml-auto" disabled={exporting || total === 0} onClick={exportCsv}>
            <Download />
            {exporting ? "Exporting…" : "Export CSV"}
          </Button>
        )}
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={History}
          title={hasFilters ? "No matching entries" : "Nothing recorded yet"}
          description={
            hasFilters
              ? "Try widening the date range or clearing a filter."
              : "Changes to employees, users and company settings will appear here."
          }
        />
      ) : (
        <>
          {/* Narrow screens: one block per entry, so the changes — the point of the tab — are never off-screen. */}
          <ul className="divide-y md:hidden">
            {items.map((entry) => (
              <li key={entry.id} className="space-y-2 p-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <span className="font-medium tabular-nums">{formatDateTime(entry.createdAt, timeZone)}</span>
                  <span className="text-muted-foreground">· {entry.actor}</span>
                  <Badge variant="outline">{entry.action}</Badge>
                </div>
                <p className="text-sm text-muted-foreground">{entry.record}</p>
                <Changes changes={entry.changes} />
                {entry.reason && <Reason reason={entry.reason} />}
                {(entry.source || entry.ip) && (
                  <p className="break-all text-xs text-muted-foreground">
                    {[entry.source, entry.ip].filter(Boolean).join(" · ")}
                  </p>
                )}
              </li>
            ))}
          </ul>

          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Record</TableHead>
                  <TableHead>Change</TableHead>
                  <TableHead>From</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="align-top whitespace-nowrap tabular-nums">
                      {formatDateTime(entry.createdAt, timeZone)}
                    </TableCell>
                    <TableCell className="align-top">{entry.actor}</TableCell>
                    <TableCell className="align-top">
                      <Badge variant="outline">{entry.action}</Badge>
                    </TableCell>
                    <TableCell className="align-top whitespace-normal">{entry.record}</TableCell>
                    <TableCell className="align-top whitespace-normal">
                      <Changes changes={entry.changes} />
                      {entry.reason && <Reason reason={entry.reason} />}
                    </TableCell>
                    <TableCell className="align-top whitespace-normal">
                      <Origin entry={entry} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t p-3 text-sm text-muted-foreground">
        <span>
          {total} {total === 1 ? "entry" : "entries"}
        </span>
        <div className="flex items-center gap-2">
          <span>
            Page {Math.min(page, pageCount)} of {pageCount}
          </span>
          <Button variant="outline" size="icon-sm" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Next page"
            disabled={page >= pageCount}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
    </Card>
  );
}
