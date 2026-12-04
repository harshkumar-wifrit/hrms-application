"use client";

import { useEffect, useState } from "react";
import { ArrowRight, History } from "lucide-react";
import type { EmployeeAuditChange, EmployeeAuditResponse } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ModuleLockedState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatDateTime } from "./employee-format";

type Failure = { kind: "locked" } | { kind: "forbidden" } | { kind: "error"; message: string };

function describeFailure(err: unknown): Failure {
  if (err instanceof ApiError && err.code === "MODULE_LOCKED") return { kind: "locked" };
  if (err instanceof ApiError && err.status === 403) return { kind: "forbidden" };
  return { kind: "error", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };
}

function Value({ value }: { value: string | null }) {
  return value === null ? <span className="text-muted-foreground">empty</span> : <span>{value}</span>;
}

function Change({ change }: { change: EmployeeAuditChange }) {
  return (
    <li className="flex flex-wrap items-center gap-x-1.5">
      <span className="text-muted-foreground">{change.label}:</span>
      {change.from !== null && (
        <>
          <s className="text-muted-foreground">{change.from}</s>
          <ArrowRight className="size-3 text-muted-foreground" aria-label="changed to" />
        </>
      )}
      <Value value={change.to} />
    </li>
  );
}

export function Changes({ changes }: { changes: EmployeeAuditChange[] }) {
  if (changes.length === 0) return <span className="text-sm text-muted-foreground">No field changes recorded</span>;
  return (
    <ul className="space-y-0.5 text-sm">
      {changes.map((change) => (
        <Change key={change.label} change={change} />
      ))}
    </ul>
  );
}

/** Loaded when the tab first opens (it is mounted lazily by the parent) and again after an edit. */
export function AuditTab({
  employeeId,
  timeZone,
  reloadKey,
}: {
  employeeId: string;
  timeZone: string;
  /** Bumped by the page after a save so a new audit row shows up without a refresh. */
  reloadKey: number;
}) {
  const [data, setData] = useState<EmployeeAuditResponse | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  // Every setState runs inside .then/.catch, never synchronously in the effect body.
  useEffect(() => {
    let ignore = false;

    apiClient<EmployeeAuditResponse>(`/api/core-hr/employees/${employeeId}/audit`)
      .then((response) => {
        if (ignore) return;
        setData(response);
        setFailure(null);
      })
      .catch((err) => {
        if (!ignore) setFailure(describeFailure(err));
      });

    return () => {
      ignore = true;
    };
  }, [employeeId, reloadKey, retryCount]);

  if (failure?.kind === "locked") return <ModuleLockedState />;
  if (failure?.kind === "forbidden") return <ForbiddenState variant="role" />;
  if (failure) {
    return <ErrorState message={failure.message} onRetry={() => setRetryCount((count) => count + 1)} />;
  }
  if (!data) return <LoadingState />;

  if (data.items.length === 0) {
    return (
      <EmptyState
        icon={History}
        title="No changes recorded"
        description="Edits to this employee's record will appear here, with who made them and when."
      />
    );
  }

  return (
    <div className="rounded-xl border">
      {/* Narrow screens: one block per entry, so the changes — the point of the tab — are never off-screen. */}
      <ul className="divide-y md:hidden">
        {data.items.map((entry) => (
          <li key={entry.id} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="font-medium tabular-nums">{formatDateTime(entry.createdAt, timeZone)}</span>
              <span className="text-muted-foreground">· {entry.actor}</span>
              <Badge variant="outline">{entry.action}</Badge>
            </div>
            <Changes changes={entry.changes} />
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
              <TableHead>Change</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="align-top whitespace-nowrap tabular-nums">
                  {formatDateTime(entry.createdAt, timeZone)}
                </TableCell>
                <TableCell className="align-top">{entry.actor}</TableCell>
                <TableCell className="align-top">
                  <Badge variant="outline">{entry.action}</Badge>
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  <Changes changes={entry.changes} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data.total > data.items.length && (
        <p className="border-t p-3 text-xs text-muted-foreground">
          Showing the {data.items.length} most recent of {data.total} changes.
        </p>
      )}
    </div>
  );
}
