"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ListChecks, RefreshCw } from "lucide-react";
import {
  DEAD_JOB_PAGE_SIZE,
  JOB_STATUSES,
  type DeadJobListResponse,
  type JobStatus,
  type JobSummaryResponse,
  type WorkerHealth,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatDateTime } from "../devices/device-format";
import { JobActions } from "./job-actions";
import { describeWorker, type WorkerState } from "./job-format";

const STATUS_LABELS: Record<JobStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Retrying",
  dead: "Dead",
};

const messageOf = (err: unknown): string => (err instanceof ApiError ? err.message : "Something went wrong. Try again.");

const fetchSummary = () => apiClient<JobSummaryResponse>("/api/jobs/summary");
const fetchDead = (page: number) => apiClient<DeadJobListResponse>(`/api/jobs/dead?page=${page}`);
// A 503 means "no worker has reported in", which is an answer, not a failure of this page.
const fetchWorker = () =>
  apiClient<WorkerHealth>("/health/worker").catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 503) return null;
    throw err;
  });

export function JobsPage() {
  const [summary, setSummary] = useState<JobSummaryResponse | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [dead, setDead] = useState<DeadJobListResponse | null>(null);
  const [deadError, setDeadError] = useState<string | null>(null);
  const [worker, setWorker] = useState<WorkerState>("loading");
  const [page, setPage] = useState(1);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadSummary = useCallback(async () => {
    setSummaryError(null);
    try {
      setSummary(await fetchSummary());
    } catch (err) {
      setSummaryError(messageOf(err));
    }
  }, []);

  const loadDead = useCallback(async () => {
    setDeadError(null);
    try {
      const response = await fetchDead(page);
      // The last job on the last page was just replayed or discarded: step back instead of showing an empty page.
      if (response.items.length === 0 && response.total > 0 && page > 1) setPage(Math.ceil(response.total / DEAD_JOB_PAGE_SIZE));
      else setDead(response);
    } catch (err) {
      setDeadError(messageOf(err));
    }
  }, [page]);

  const loadWorker = useCallback(async () => {
    try {
      setWorker(await fetchWorker());
    } catch {
      setWorker("unavailable");
    }
  }, []);

  // Fetches on mount and when the page changes; every setState is inside a .then/.catch, never synchronously in
  // the effect body (react-hooks/set-state-in-effect), so the previous rows stay while the next page loads.
  useEffect(() => {
    let ignore = false;
    fetchDead(page)
      .then((response) => {
        if (ignore) return;
        if (response.items.length === 0 && response.total > 0 && page > 1) setPage(Math.ceil(response.total / DEAD_JOB_PAGE_SIZE));
        else {
          setDead(response);
          setDeadError(null);
        }
      })
      .catch((err) => {
        if (!ignore) setDeadError(messageOf(err));
      });
    return () => {
      ignore = true;
    };
  }, [page]);

  useEffect(() => {
    let ignore = false;
    fetchSummary()
      .then((response) => {
        if (!ignore) {
          setSummary(response);
          setSummaryError(null);
        }
      })
      .catch((err) => {
        if (!ignore) setSummaryError(messageOf(err));
      });
    fetchWorker()
      .then((response) => {
        if (!ignore) setWorker(response);
      })
      .catch(() => {
        if (!ignore) setWorker("unavailable");
      });
    return () => {
      ignore = true;
    };
  }, []);

  async function handleRefresh() {
    setIsRefreshing(true);
    await Promise.all([loadSummary(), loadDead(), loadWorker()]);
    setIsRefreshing(false);
  }

  // After a replay or discard both the counts and the list have moved.
  function handleChanged() {
    void loadSummary();
    void loadDead();
  }

  const workerLine = describeWorker(worker);
  const pageCount = dead ? Math.max(1, Math.ceil(dead.total / dead.pageSize)) : 1;

  return (
    <div className="min-w-0 space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Background jobs</h1>
          <p className="text-sm text-muted-foreground">
            Work that runs outside a request: notifications, scans, imports. A job that keeps failing ends up under Dead
            jobs, where you can run it again or discard it.
          </p>
          <p className="mt-1 flex items-center gap-2 text-sm">
            {workerLine.tone === "ok" ? <StatusBadge status="online" label="Worker running" /> : null}
            {workerLine.tone === "down" ? <StatusBadge status="offline" label="No worker" /> : null}
            <span className="text-muted-foreground">{workerLine.text}</span>
          </p>
        </div>
        <Button variant="outline" onClick={handleRefresh} disabled={isRefreshing}>
          <RefreshCw className={isRefreshing ? "animate-spin" : undefined} /> Refresh
        </Button>
      </div>

      <section aria-label="Queue" className="space-y-3">
        {summary === null && !summaryError && <LoadingState className="p-4" />}
        {summaryError && <ErrorState message={summaryError} onRetry={loadSummary} />}
        {summary !== null && !summaryError && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {JOB_STATUSES.map((status) => (
                <div key={status} className="rounded-xl border p-4">
                  <p className="text-sm text-muted-foreground">{STATUS_LABELS[status]}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{summary.byStatus[status]}</p>
                </div>
              ))}
            </div>

            {summary.byType.length > 0 && (
              <div className="rounded-xl border">
                <h2 className="border-b p-3 text-sm font-medium">By job type</h2>
                <ul className="divide-y">
                  {summary.byType.map((row) => (
                    <li key={row.type} className="flex flex-wrap items-center justify-between gap-2 p-3">
                      <span className="min-w-0 font-mono text-sm break-all">{row.type}</span>
                      <span className="flex flex-wrap gap-1">
                        {JOB_STATUSES.filter((status) => row.counts[status] > 0).map((status) => (
                          <StatusBadge key={status} status={status} label={`${row.counts[status]} ${STATUS_LABELS[status].toLowerCase()}`} />
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>

      <section aria-label="Dead jobs" className="rounded-xl border">
        <div className="flex items-center gap-2 border-b p-3">
          <h2 className="text-sm font-medium">Dead jobs</h2>
          {dead && <Badge variant="secondary">{dead.total}</Badge>}
        </div>

        {dead === null && !deadError && <LoadingState className="p-4" />}
        {deadError && <ErrorState message={deadError} onRetry={loadDead} className="m-4" />}

        {dead !== null && !deadError && dead.items.length === 0 && (
          <EmptyState
            icon={CheckCircle2}
            title="Nothing has given up"
            description="Jobs that fail are retried automatically. One that runs out of attempts shows up here."
            className="m-4"
          />
        )}

        {dead !== null && !deadError && dead.items.length > 0 && (
          <>
            <ul className="divide-y">
              {dead.items.map((job) => (
                <li key={job.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-medium break-all">{job.type}</span>
                      <span className="text-sm text-muted-foreground">{job.tenant?.name ?? "Platform"}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {job.attempts} of {job.maxAttempts} attempts
                      {job.finishedAt ? ` · gave up ${formatDateTime(job.finishedAt)}` : ""} · created {formatDateTime(job.createdAt)}
                    </p>
                    <p className="text-sm break-words text-destructive">{job.lastError ?? "No error was recorded."}</p>
                  </div>
                  <JobActions job={job} onChanged={handleChanged} />
                </li>
              ))}
            </ul>

            {pageCount > 1 && (
              <div className="flex items-center justify-between gap-2 border-t p-3 text-sm">
                <span className="text-muted-foreground">
                  Page {dead.page} of {pageCount}
                </span>
                <span className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={dead.page <= 1} onClick={() => setPage(dead.page - 1)}>
                    Previous
                  </Button>
                  <Button size="sm" variant="outline" disabled={dead.page >= pageCount} onClick={() => setPage(dead.page + 1)}>
                    Next
                  </Button>
                </span>
              </div>
            )}
          </>
        )}
      </section>

      {summary !== null && summary.byType.length === 0 && !summaryError && (
        <EmptyState
          icon={ListChecks}
          title="No jobs yet"
          description="Nothing has been queued. Jobs appear here as features that run in the background are used."
        />
      )}
    </div>
  );
}
