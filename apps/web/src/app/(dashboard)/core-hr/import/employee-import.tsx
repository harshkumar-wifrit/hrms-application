"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Upload, CheckCircle2, CircleAlert, FileText, Download, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiClient, apiDownload, apiUploadCsv, ApiError } from "@/lib/api-client";

type BatchResponse = { batchId: string; status: string; totalRows: number; warnings: string[] };
type Issue = { rowNumber: number; column: string; message: string };
type Preview = { batchId: string; status: string; totalRows: number; validRows: number; invalidRows: number; warnings: string[]; issues: Issue[] };
type Results = { batchId: string; kind: "employees" | "employment_history" | "leave_opening_balance"; status: string; mode: string; totalRows: number; importedRows: number; skippedRows: number; created: Array<{ id: string; code: string; name: string }>; affectedEmployees: Array<{ id: string; code: string; name: string }>; openingBalances: Array<{ rowNumber: number; employeeCode: string; leaveTypeCode: string; balance: string; unit: string; asOfDate: string }>; skipped: Array<{ rowNumber: number; errors: Issue[] }> };

type BatchStatus = "uploaded" | "validating" | "validated" | "committing" | "committed" | "failed" | "cancelled";
type BatchItem = { id: string; fileName: string; kind: "employees" | "employment_history" | "leave_opening_balance"; status: BatchStatus; totalRows: number; failureMessage: string | null };
type CommitAccepted = { batchId: string; status: "committing" };
/** A batch whose validation or commit job is queued or running; the page polls it. */
type PendingStatus = "validating" | "committing";

// Validation and commit run as background jobs (spec 41 on spec 29): the page asks for the batch's status until it settles.
const POLL_INTERVAL_MS = 2000;

export function EmployeeImport({ initialBatchId, leaveOpening = false }: { initialBatchId?: string; leaveOpening?: boolean }) {
  const base = leaveOpening ? "/api/leave/imports" : "/api/core-hr/imports";
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<"employees" | "employment_history" | "leave_opening_balance">(leaveOpening ? "leave_opening_balance" : "employees");
  const [batch, setBatch] = useState<BatchResponse | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mode, setMode] = useState<"all_or_nothing" | "partial">("all_or_nothing");
  const [results, setResults] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The batch whose validation or commit job is queued or running, and why it failed (the batch's own failure message).
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [pendingStatus, setPendingStatus] = useState<PendingStatus | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const settle = useCallback(async (item: BatchItem) => {
    if (item.status === "validating" || item.status === "committing") {
      setPendingId(item.id);
      setPendingStatus(item.status);
      return;
    }
    setPendingId(null);
    setPendingStatus(null);
    if (item.status === "committed") {
      setResults(await apiClient<Results>(`${base}/${encodeURIComponent(item.id)}/results`));
    } else if (item.status === "failed") {
      setFailure(item.failureMessage ?? "The import failed. Nothing was imported.");
    } else if (item.status === "cancelled") {
      setNotice(`The import of ${item.fileName} was cancelled before anything was imported.`);
    } else {
      setKind(item.kind);
      setBatch({ batchId: item.id, status: item.status, totalRows: item.totalRows, warnings: [] });
      setPreview(await apiClient<Preview>(`${base}/${encodeURIComponent(item.id)}/preview`));
    }
  }, [base]);

  // Opened from a notification or a bookmarked link (`?batch=`): show that batch where it stands.
  useEffect(() => {
    if (!initialBatchId) return;
    let cancelled = false;
    apiClient<{ item: BatchItem }>(`${base}/${encodeURIComponent(initialBatchId)}`)
      .then((body) => (cancelled ? undefined : settle(body.item)))
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof ApiError ? cause.message : "The import batch could not be loaded. Try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [initialBatchId, settle, base]);

  // While a validation or commit job runs, ask for the batch's status every few seconds until it settles.
  useEffect(() => {
    if (!pendingId || !pendingStatus) return;
    let stopped = false;
    const poll = async () => {
      try {
        const body = await apiClient<{ item: BatchItem }>(`${base}/${encodeURIComponent(pendingId)}`);
        if (stopped) return;
        if (body.item.status !== pendingStatus) {
          await settle(body.item);
          return;
        }
      } catch (cause) {
        if (stopped) return;
        setError(cause instanceof ApiError ? cause.message : "The import status could not be checked. Retrying…");
      }
      if (!stopped) pollTimer.current = setTimeout(() => void poll(), POLL_INTERVAL_MS);
    };
    pollTimer.current = setTimeout(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [pendingId, pendingStatus, settle, base]);

  async function uploadAndValidate() {
    if (!file) return;
    setBusy(true);
    setError(null);
    setBatch(null);
    setPreview(null);
    setResults(null);
    setFailure(null);
    setNotice(null);
    setPendingId(null);
    setPendingStatus(null);
    try {
      // The upload only stages the file; validation runs in a job. The poll above shows the preview when it finishes.
      const created = await apiUploadCsv<BatchResponse>(leaveOpening ? base : `${base}?kind=${kind}`, file);
      setBatch(created);
      setPendingId(created.batchId);
      setPendingStatus("validating");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "The CSV could not be uploaded. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function download(path: string) {
    setError(null);
    try {
      const result = await apiDownload(path);
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = result.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "The file could not be downloaded. Try again.");
    }
  }

  async function cancelImport() {
    if (!batch || results) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient(`${base}/${encodeURIComponent(batch.batchId)}`, { method: "DELETE" });
      setPreview(null);
      setBatch(null);
      setFile(null);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "The import could not be cancelled. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function commitImport() {
    if (!preview || !batch) return;
    setBusy(true);
    setError(null);
    setFailure(null);
    try {
      const accepted = await apiClient<CommitAccepted>(`${base}/${encodeURIComponent(batch.batchId)}/commit`, {
        method: "POST",
        body: { mode },
      });
      setPendingId(accepted.batchId);
      setPendingStatus("committing");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "The import could not be committed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  // Embedded in the leave balances page (which has the <main> and <h1>), the opening-balance import is a section.
  const Root = leaveOpening ? "section" : "main";
  const Heading = leaveOpening ? "h2" : "h1";
  return (
    <Root className={leaveOpening ? "space-y-6 pt-4" : "space-y-6 p-6"}>
      <header>
        <Heading className={leaveOpening ? "text-xl font-semibold" : "text-2xl font-semibold"}>{leaveOpening ? "Opening leave balances" : "Bulk employee import"}</Heading>
        <p className="mt-1 text-sm text-muted-foreground">Upload a CSV to validate {leaveOpening ? "opening balances" : "employee rows"}. Upload and preview do not change balances or employee records.</p>
      </header>

      <Card>
        <CardHeader><CardTitle>Choose an import CSV</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            {!leaveOpening && <div className="space-y-1">
              <label className="block text-sm font-medium" htmlFor="employee-import-kind">Import type</label>
              <select id="employee-import-kind" value={kind} onChange={(event) => { setKind(event.currentTarget.value === "employment_history" ? "employment_history" : "employees"); setFile(null); setPreview(null); setBatch(null); setResults(null); }} className="rounded-md border bg-background px-3 py-2 text-sm">
                <option value="employees">Employees</option>
                <option value="employment_history">Employment history</option>
              </select>
            </div>}
            <Button type="button" variant="outline" onClick={() => void download(leaveOpening ? `${base}/template.csv` : `${base}/templates/${kind}`)}>
              <Download /> Download {leaveOpening ? "opening balance" : kind === "employees" ? "employee" : "history"} template
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">Maximum 5 MB and 5,000 rows. Use UTF-8 or Windows-1252. Download the template for required columns, field formats, and tenant-local allowed values.</p>
          <label className="block text-sm font-medium" htmlFor="employee-import-file">CSV file</label>
          <input
            id="employee-import-file"
            type="file"
            accept=".csv,text/csv"
            aria-describedby="employee-import-help"
            onChange={(event) => { setFile(event.currentTarget.files?.[0] ?? null); setError(null); setPreview(null); setBatch(null); }}
            className="block w-full rounded-md border bg-background px-3 py-2 text-sm file:mr-3 file:rounded file:border-0 file:bg-muted file:px-3 file:py-1.5"
          />
          <p id="employee-import-help" className="text-xs text-muted-foreground">Uploaded personal values are encrypted while staged.</p>
          <Button onClick={uploadAndValidate} disabled={!file || busy} aria-busy={busy}>
            <Upload /> {busy ? "Uploading and validating…" : "Upload and preview"}
          </Button>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
          {batch?.warnings.map((warning) => <p key={warning} role="status" className="text-sm text-amber-700">{warning}</p>)}
        </CardContent>
      </Card>

      {/* Shown only until the batch is committed: once the results exist, they replace this preview, so a skipped row's
          message is listed once (under "Skipped rows and reasons") and the batch is not shown as merely validated. */}
      {preview && !results && <Card aria-live="polite">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FileText className="size-5" /> Validation preview</CardTitle>
          <p className="text-sm text-muted-foreground">Batch {preview.batchId} · {pendingStatus ?? (failure ? "failed" : preview.status)}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-md border p-3"><span className="block text-xs text-muted-foreground">Total rows</span><strong>{preview.totalRows}</strong></div>
            <div className="rounded-md border p-3"><span className="block text-xs text-muted-foreground">Valid rows</span><strong>{preview.validRows}</strong></div>
            <div className="rounded-md border p-3"><span className="block text-xs text-muted-foreground">Invalid rows</span><strong>{preview.invalidRows}</strong></div>
          </div>
            {preview.issues.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-emerald-700"><CheckCircle2 className="size-4" /> All rows passed validation.</p>
          ) : (
            <div className="space-y-2" role="region" aria-label="Row validation errors">
              <h2 className="font-medium">Rows to correct</h2>
              <ul className="max-h-96 space-y-2 overflow-y-auto rounded-md border p-3">
                {preview.issues.map((issue, index) => (
                  <li key={`${issue.rowNumber}-${issue.column}-${index}`} className="flex items-start gap-2 text-sm">
                    <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
                    <span>Row {issue.rowNumber}, {issue.column}: {issue.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!pendingId && !failure && <div className="space-y-3 border-t pt-4">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Import mode</legend>
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="import-mode" value="all_or_nothing" checked={mode === "all_or_nothing"} onChange={() => setMode("all_or_nothing")} />
                All or nothing (default)
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="import-mode" value="partial" checked={mode === "partial"} onChange={() => setMode("partial")} />
                Import valid rows and skip invalid rows
              </label>
            </fieldset>
            {mode === "all_or_nothing" && preview.invalidRows > 0 && <p className="text-sm text-muted-foreground">Correct every invalid row before an all-or-nothing import can proceed.</p>}
            <Button onClick={commitImport} disabled={busy || (mode === "all_or_nothing" && preview.invalidRows > 0)}>
              {busy ? "Importing…" : `Confirm import (${mode === "partial" ? preview.validRows : preview.totalRows} rows)`}
            </Button>
            {preview.invalidRows > 0 && <Button variant="outline" onClick={() => void download(`${base}/${encodeURIComponent(batch!.batchId)}/errors.csv`)}><Download /> Download error CSV</Button>}
            <Button variant="outline" onClick={cancelImport} disabled={busy}><X /> Cancel before import</Button>
          </div>}
        </CardContent>
      </Card>}

      {(pendingId || failure) && <Card aria-live="polite">
        <CardHeader><CardTitle>{failure ? "Import failed" : pendingStatus === "validating" ? "Validating" : "Importing"}</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {pendingStatus === "validating" && <p role="status">Checking the rows in the background… This page shows the preview when validation finishes.</p>}
          {pendingStatus === "committing" && <p role="status">Importing in the background… This page updates when the import finishes. If you leave, you will be notified if it fails.</p>}
          {failure && <div role="alert" className="space-y-1">
            <p className="flex items-center gap-2 font-medium text-destructive"><CircleAlert className="size-4" /> Nothing was imported.</p>
            <p>{failure}</p>
          </div>}
        </CardContent>
      </Card>}

      {results && <Card aria-live="polite">
        <CardHeader><CardTitle>Import results</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p role="status" className="text-sm">{results.importedRows} {results.kind === "employees" ? "employees created" : results.kind === "employment_history" ? "history events imported" : "opening balances posted"}; {results.skippedRows} rows skipped from {results.totalRows} uploaded.</p>
          <Button variant="outline" onClick={() => void download(`${base}/${encodeURIComponent(results.batchId)}/reconciliation.csv`)}><Download /> Download reconciliation CSV</Button>
          {results.openingBalances?.length > 0 && <ul className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-3 text-sm" aria-label="Posted opening balances">
            {results.openingBalances.map((item) => <li key={item.rowNumber}>Row {item.rowNumber}: {item.employeeCode} · {item.leaveTypeCode} · {item.balance} {item.unit} as of {item.asOfDate}</li>)}
          </ul>}
          {results.created.length > 0 && <div className="space-y-2">
            <h2 className="font-medium">Created employees</h2>
            <ul className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-3 text-sm">
              {results.created.map((employee) => <li key={employee.id}>{employee.code} · {employee.name}</li>)}
            </ul>
          </div>}
          {results.affectedEmployees.length > 0 && <div className="space-y-2">
            <h2 className="font-medium">Employees with imported history</h2>
            <ul className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-3 text-sm">
              {results.affectedEmployees.map((employee) => <li key={employee.id}>{employee.code} · {employee.name}</li>)}
            </ul>
          </div>}
          {results.skipped.length > 0 && <div className="space-y-2">
            <h2 className="font-medium">Skipped rows and reasons</h2>
            <ul className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-3 text-sm">
              {results.skipped.map((item) => <li key={item.rowNumber}>
                <strong>Row {item.rowNumber}</strong>
                <ul className="list-inside list-disc pl-2 text-muted-foreground">
                  {item.errors.map((issue, index) => <li key={`${issue.column}-${index}`}>{issue.column}: {issue.message}</li>)}
                </ul>
              </li>)}
            </ul>
          </div>}
        </CardContent>
      </Card>}
    </Root>
  );
}
