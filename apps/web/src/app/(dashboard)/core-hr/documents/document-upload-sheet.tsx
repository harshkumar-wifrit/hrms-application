"use client";

import { useState } from "react";
import { toast } from "sonner";
import {
  DOCUMENT_ACCEPT,
  DOCUMENT_MAX_BYTES,
  uploadProblem,
  type DocumentItem,
  type DocumentUploadResponse,
  type EmployeeDocumentsResponse,
} from "@hrms/shared";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient, ApiError, uploadToStorage } from "@/lib/api-client";
import { Field, SectionSheet } from "../employees/form-parts";
import { formatFileSize } from "./document-format";

type UploadableType = EmployeeDocumentsResponse["uploadableTypes"][number];
type Errors = Partial<Record<"typeId" | "file" | "expiresOn", string>>;
type Phase = { kind: "idle" } | { kind: "uploading"; fraction: number } | { kind: "confirming" };

/**
 * Upload one document (spec 36, DOC-004): ask the API for a link, PUT the file straight to the store with progress,
 * then confirm. The file is checked here first with the same rules the API applies, so a refusal names its reason before
 * anything is sent. A failed upload keeps the form filled: Save becomes "Try again" and starts over with a fresh link.
 * On a phone, the file picker offers the camera — images are an allowed type.
 */
export function DocumentUploadSheet({
  employeeId,
  types,
  initialTypeId,
  today,
  onClose,
  onUploaded,
}: {
  employeeId: string;
  types: UploadableType[];
  initialTypeId?: string;
  /** `YYYY-MM-DD` in the tenant's timezone: an expiry date may not be earlier. */
  today: string;
  onClose: () => void;
  onUploaded: (item: DocumentItem) => void;
}) {
  const [typeId, setTypeId] = useState(initialTypeId ?? types[0]?.id ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [expiresOn, setExpiresOn] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [failed, setFailed] = useState(false);

  const type = types.find((candidate) => candidate.id === typeId);
  const busy = phase.kind !== "idle";

  function chooseFile(next: File | null) {
    setFile(next);
    setFailed(false);
    setFormError(null);
    const problem = next ? uploadProblem({ filename: next.name, contentType: next.type, sizeBytes: next.size }) : null;
    setErrors((current) => ({ ...current, file: problem ?? undefined }));
  }

  async function submit() {
    const nextErrors: Errors = {};
    if (!type) nextErrors.typeId = "Choose a document type";
    if (!file) nextErrors.file = "Choose a file";
    else {
      const problem = uploadProblem({ filename: file.name, contentType: file.type, sizeBytes: file.size });
      if (problem) nextErrors.file = problem;
    }
    if (type?.requiresExpiry && !expiresOn) nextErrors.expiresOn = "Enter the expiry date";
    if (expiresOn && expiresOn < today) nextErrors.expiresOn = "The expiry date has already passed";
    setErrors(nextErrors);
    setFormError(null);
    if (Object.keys(nextErrors).length > 0 || !file || !type) return;

    setPhase({ kind: "uploading", fraction: 0 });
    try {
      const started = await apiClient<DocumentUploadResponse>("/api/documents/upload-url", {
        method: "POST",
        body: { employeeId, typeId: type.id, filename: file.name, contentType: file.type, sizeBytes: file.size, expiresOn: expiresOn || null },
      });
      await uploadToStorage(started.upload, file, (fraction) => setPhase({ kind: "uploading", fraction }));
      setPhase({ kind: "confirming" });
      const { item } = await apiClient<{ item: DocumentItem }>(`/api/documents/${started.item.id}/confirm`, { method: "POST" });
      toast.success("Uploaded", { description: "It will be available once the virus scan has finished, usually within a few minutes." });
      onUploaded(item);
      onClose();
    } catch (err) {
      setFailed(true);
      if (err instanceof ApiError && (err.field === "file" || err.field === "typeId" || err.field === "expiresOn")) {
        setErrors({ [err.field]: err.message });
      } else {
        setFormError(err instanceof Error ? err.message : "The upload didn't finish. Try again.");
      }
    } finally {
      setPhase({ kind: "idle" });
    }
  }

  const progress = phase.kind === "uploading" ? Math.round(phase.fraction * 100) : phase.kind === "confirming" ? 100 : null;

  return (
    <SectionSheet
      title="Upload document"
      description={`PDF, PNG, JPG or DOCX, up to ${formatFileSize(DOCUMENT_MAX_BYTES)}. Files are scanned for viruses before anyone can open them.`}
      submitting={busy}
      submitLabel={failed ? "Try again" : "Upload"}
      formError={formError}
      onSubmit={submit}
      onClose={() => !busy && onClose()}
    >
      <Field id="document-type" label="Document type" error={errors.typeId}>
        <Select value={typeId} onValueChange={(next) => setTypeId(String(next))} disabled={busy}>
          <SelectTrigger id="document-type" className="w-full" aria-invalid={Boolean(errors.typeId)}>
            <SelectValue placeholder="Choose a type">{(value: string) => types.find((candidate) => candidate.id === value)?.name ?? "Choose a type"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {types.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field id="document-file" label="File" error={errors.file} hint={file ? `${file.name} · ${formatFileSize(file.size)}` : undefined}>
        <Input
          id="document-file"
          type="file"
          accept={DOCUMENT_ACCEPT}
          disabled={busy}
          onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
          aria-invalid={Boolean(errors.file)}
          aria-describedby={errors.file ? "document-file-error" : undefined}
        />
      </Field>

      <Field
        id="document-expiry"
        label="Expiry date"
        optional={!type?.requiresExpiry}
        hint={type?.requiresExpiry ? "Required for this type. You'll be reminded before it expires." : "If the document expires, add the date to get a reminder."}
        error={errors.expiresOn}
      >
        <Input
          id="document-expiry"
          type="date"
          min={today}
          value={expiresOn}
          disabled={busy}
          onChange={(event) => setExpiresOn(event.target.value)}
          aria-invalid={Boolean(errors.expiresOn)}
        />
      </Field>

      {progress !== null && (
        <div className="space-y-1.5" aria-live="polite">
          <div
            className="h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
            aria-label="Upload progress"
          >
            <div className="h-full bg-primary transition-[width]" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-xs text-muted-foreground">{phase.kind === "confirming" ? "Finishing…" : `Uploading… ${progress}%`}</p>
        </div>
      )}
    </SectionSheet>
  );
}
