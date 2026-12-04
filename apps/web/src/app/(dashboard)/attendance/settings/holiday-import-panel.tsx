"use client";

import { useRef, useState } from "react";
import { CheckCircle2, CircleAlert, Upload } from "lucide-react";
import { toast } from "sonner";
import type { HolidayCalendarView, HolidayImportPreview } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiUploadCsv } from "@/lib/api-client";
import { formatHolidayDate } from "@/lib/holiday-format";
import { messageOf } from "./holiday-types";

/**
 * CSV import (spec 48 on spec 41): upload → preview with every row error (row, column, reason) → confirm. The preview
 * writes nothing; the confirm sends the same file with the preview's fingerprint and is refused if the calendar changed.
 */
export function HolidayImportPanel({ calendar, onImported }: { calendar: HolidayCalendarView; onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<HolidayImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const reset = () => {
    setFile(null);
    setPreview(null);
    if (input.current) input.current.value = "";
  };

  const previewFile = async () => {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      setPreview(await apiUploadCsv<HolidayImportPreview>(`/api/holidays/calendars/${calendar.id}/import/preview`, file));
    } catch (err) {
      setError(messageOf(err, "The file could not be checked. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!file || !preview || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiUploadCsv<{ imported: number }>(
        `/api/holidays/calendars/${calendar.id}/import/confirm?fingerprint=${encodeURIComponent(preview.fingerprint)}`,
        file,
      );
      toast.success(`${result.imported} holiday${result.imported === 1 ? "" : "s"} imported${calendar.status === "draft" ? " into the draft" : ""}`);
      reset();
      onImported();
    } catch (err) {
      setError(messageOf(err, "The import failed; nothing was imported."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import holidays from CSV</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Columns <code>date,name,kind</code> and optionally <code>note</code>; dates as YYYY-MM-DD in {calendar.year}; kind <code>mandatory</code> or{" "}
          <code>optional</code>. Up to 366 rows, 5 MB, UTF-8 or Windows-1252. Existing holidays are never overwritten, and importing never publishes.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <label htmlFor={`import-${calendar.id}`} className="block text-sm font-medium">
              CSV file
            </label>
            <input
              ref={input}
              id={`import-${calendar.id}`}
              type="file"
              accept=".csv,text/csv"
              className="block max-w-full text-sm file:mr-3 file:rounded-md file:border file:bg-background file:px-3 file:py-1.5"
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0] ?? null);
                setPreview(null);
                setError(null);
              }}
            />
          </div>
          <Button type="button" variant="outline" onClick={() => void previewFile()} disabled={!file || busy}>
            <Upload /> {busy && !preview ? "Checking…" : "Preview"}
          </Button>
        </div>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {preview && (
          <div className="space-y-3" aria-live="polite">
            <p className="flex items-center gap-2 text-sm font-medium">
              {preview.invalidRows === 0 ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : <CircleAlert className="size-4 text-destructive" aria-hidden />}
              {preview.totalRows} row{preview.totalRows === 1 ? "" : "s"}: {preview.validRows} valid, {preview.invalidRows} with errors.
            </p>
            {preview.warnings.map((warning) => (
              <p key={warning} className="text-sm text-muted-foreground">
                {warning}
              </p>
            ))}
            {preview.issues.length > 0 && (
              <Table>
                <caption className="sr-only">Rows with errors</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>Column</TableHead>
                    <TableHead>Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.issues.map((issue) => (
                    <TableRow key={`${issue.rowNumber}-${issue.column}-${issue.message}`}>
                      <TableCell className="tabular-nums">{issue.rowNumber}</TableCell>
                      <TableCell>{issue.column}</TableCell>
                      <TableCell className="whitespace-normal">{issue.message}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {preview.rows.length > 0 && (
              <details className="rounded-lg border p-3 text-sm">
                <summary className="cursor-pointer font-medium">Valid rows ({preview.rows.length})</summary>
                <ul className="mt-2 space-y-1">
                  {preview.rows.map((row) => (
                    <li key={row.rowNumber}>
                      {formatHolidayDate(row.date)} — {row.name} ({row.kind})
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="flex flex-wrap gap-2">
              {preview.invalidRows === 0 ? (
                <Button onClick={() => void confirm()} disabled={busy}>
                  {busy ? "Importing…" : `Import ${preview.validRows} holiday${preview.validRows === 1 ? "" : "s"}`}
                </Button>
              ) : (
                <p className="text-sm text-muted-foreground">Fix the rows above and preview the corrected file. Nothing is imported while any row has an error.</p>
              )}
              <Button variant="ghost" onClick={reset} disabled={busy}>
                Clear
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
