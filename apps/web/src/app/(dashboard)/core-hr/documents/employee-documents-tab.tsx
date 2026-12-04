"use client";

import { useEffect, useState } from "react";
import { Download, FileText, ShieldAlert, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import type { DocumentDownloadResponse, DocumentItem, EmployeeDocumentsResponse } from "@hrms/shared";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ModuleLockedState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { Field } from "../employees/form-parts";
import { formatCalendarDate, formatDateTime } from "../employees/[id]/employee-format";
import { CHECKLIST_LABELS, CHECKLIST_TONE, DOCUMENT_STATUS_LABELS, formatFileSize, SENSITIVE_LABELS } from "./document-format";
import { DocumentUploadSheet } from "./document-upload-sheet";

type Failure = { kind: "locked" } | { kind: "forbidden" } | { kind: "error"; message: string };

/** A lapsed module is a 403 too, so its code is checked before the status. */
function describeFailure(err: unknown): Failure {
  if (err instanceof ApiError && err.code === "MODULE_LOCKED") return { kind: "locked" };
  if (err instanceof ApiError && (err.status === 403 || err.status === 404)) return { kind: "forbidden" };
  return { kind: "error", message: err instanceof ApiError ? err.message : "Could not load the documents." };
}

function RemoveDocumentDialog({ document, onClose, onRemoved }: { document: DocumentItem; onClose: () => void; onRemoved: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function remove() {
    setError(null);
    setSubmitting(true);
    try {
      await apiClient(`/api/documents/${document.id}/remove`, { method: "POST", body: { reason } });
      toast.success(`${document.filename} was removed`);
      onRemoved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {document.filename}?</AlertDialogTitle>
          <AlertDialogDescription>
            It disappears from the record for everyone. The file itself is kept, and the removal is recorded with your reason.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Field id="remove-reason" label="Reason" hint="Required. Recorded in the audit log." error={error ?? undefined}>
          <Textarea id="remove-reason" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} aria-invalid={Boolean(error)} />
        </Field>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={remove} disabled={submitting}>
            {submitting ? "Removing…" : "Remove document"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DocumentRow({
  document,
  timeZone,
  canRemove,
  onRemove,
}: {
  document: DocumentItem;
  timeZone: string;
  canRemove: boolean;
  onRemove: () => void;
}) {
  const [opening, setOpening] = useState(false);

  // The link is asked for at the moment of the click — access is checked then, and the link lives for a minute.
  async function download() {
    setOpening(true);
    try {
      const { url } = await apiClient<DocumentDownloadResponse>(`/api/documents/${document.id}/download`);
      window.location.assign(url);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not open the document. Try again.");
    } finally {
      setOpening(false);
    }
  }

  return (
    <li className="flex flex-wrap items-start justify-between gap-3 py-3">
      <div className="flex min-w-0 items-start gap-3">
        <div className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-muted">
          <FileText className="size-4 text-muted-foreground" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium break-all">{document.filename}</span>
            <StatusBadge status={document.status} label={DOCUMENT_STATUS_LABELS[document.status]} />
            {document.type.sensitiveGroup && (
              <Badge variant="outline">
                <ShieldAlert /> {SENSITIVE_LABELS[document.type.sensitiveGroup]}
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            {document.type.name} · {formatFileSize(document.sizeBytes)}
            {document.expiresOn && <> · Expires {formatCalendarDate(document.expiresOn)}</>}
          </p>
          <p className="text-xs text-muted-foreground">
            Uploaded {formatDateTime(document.uploadedAt, timeZone)}
            {document.uploadedBy && <> by {document.uploadedBy.name}</>}
          </p>
          {document.status === "pending_scan" && <p className="text-xs text-muted-foreground">Being scanned for viruses — it can be opened once that has finished.</p>}
          {document.status === "quarantined" && document.quarantineReason && (
            <p className="text-xs text-destructive">{document.quarantineReason}. It can&apos;t be opened.</p>
          )}
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        {document.status === "clean" && (
          <Button variant="outline" size="sm" onClick={download} disabled={opening}>
            <Download /> {opening ? "Opening…" : "Download"}
          </Button>
        )}
        {canRemove && (
          <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${document.filename}`}>
            <Trash2 />
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * The employee record's Documents tab (spec 36, DOC-001/DOC-004): the documents this viewer may see, the checklist of
 * mandatory types, upload, download and remove. What the viewer may do comes back with the list, decided by the API.
 */
export function EmployeeDocumentsTab({ employeeId, timeZone, today }: { employeeId: string; timeZone: string; today: string }) {
  const [data, setData] = useState<EmployeeDocumentsResponse | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [version, setVersion] = useState(0);
  const [uploading, setUploading] = useState<{ typeId?: string } | null>(null);
  const [removing, setRemoving] = useState<DocumentItem | null>(null);

  // Every setState runs inside .then/.catch, never synchronously in the effect body.
  useEffect(() => {
    let ignore = false;
    apiClient<EmployeeDocumentsResponse>(`/api/documents/employees/${employeeId}`)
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
  }, [employeeId, version]);

  const reload = () => setVersion((current) => current + 1);

  if (failure?.kind === "locked") return <ModuleLockedState />;
  if (failure?.kind === "forbidden") return <ForbiddenState variant="role" />;
  if (failure) return <ErrorState message={failure.message} onRetry={reload} />;
  if (!data) return <LoadingState />;

  const uploadableIds = new Set(data.uploadableTypes.map((type) => type.id));
  const canUpload = data.uploadableTypes.length > 0;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>Documents</CardTitle>
          <CardDescription>Uploaded files are scanned for viruses before anyone can open them.</CardDescription>
          {canUpload && (
            <CardAction>
              <Button size="sm" onClick={() => setUploading({})}>
                <Upload /> Upload
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent>
          {data.items.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No documents yet"
              description={canUpload ? "Upload ID proof, certificates and letters here." : "Documents HR adds will appear here."}
              action={canUpload ? { label: "Upload a document", onClick: () => setUploading({}) } : undefined}
            />
          ) : (
            <ul className="divide-y">
              {data.items.map((document) => (
                <DocumentRow
                  key={document.id}
                  document={document}
                  timeZone={timeZone}
                  canRemove={data.canRemove}
                  onRemove={() => setRemoving(document)}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {data.checklist.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Checklist</CardTitle>
            <CardDescription>Documents every employee is asked for.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-3">
              {data.checklist.map((entry) => (
                <li key={entry.typeId} className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{entry.typeName}</span>
                    <StatusBadge status={CHECKLIST_TONE[entry.state]} label={CHECKLIST_LABELS[entry.state]} />
                  </div>
                  {entry.state === "requested" && uploadableIds.has(entry.typeId) && (
                    <Button variant="outline" size="sm" onClick={() => setUploading({ typeId: entry.typeId })}>
                      <Upload /> Upload
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {uploading && (
        <DocumentUploadSheet
          employeeId={employeeId}
          types={data.uploadableTypes}
          initialTypeId={uploading.typeId}
          today={today}
          onClose={() => setUploading(null)}
          onUploaded={reload}
        />
      )}
      {removing && <RemoveDocumentDialog document={removing} onClose={() => setRemoving(null)} onRemoved={reload} />}
    </div>
  );
}
