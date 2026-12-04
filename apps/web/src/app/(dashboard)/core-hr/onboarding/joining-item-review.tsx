"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Download, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import {
  ACCOUNT_TYPE_LABELS,
  DOCUMENT_ITEM_PREFIX,
  EDUCATION_LEVEL_LABELS,
  GENDER_LABELS,
  JOINING_ITEM_STATUS_LABELS,
  MARITAL_STATUS_LABELS,
  STATUTORY_ID_LABELS,
  type BankAccountItem,
  type DocumentDownloadResponse,
  type EmployeeAddress,
  type EmployeeDetail,
  type EmployeeDocumentsResponse,
  type JoiningFormItemView,
  type JoiningSectionKey,
} from "@hrms/shared";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { Dash, DetailList, DetailRow, MaskedBadge } from "../employees/[id]/detail-list";
import { formatCalendarDate, formatDateTime } from "../employees/[id]/employee-format";
import { DOCUMENT_STATUS_LABELS, formatFileSize } from "../documents/document-format";

/** The document type id a `document:<id>` item key names, or null for a section. */
const documentTypeIdOf = (key: string): string | null => (key.startsWith(DOCUMENT_ITEM_PREFIX) ? key.slice(DOCUMENT_ITEM_PREFIX.length) : null);

// Spec 46 review panel: the submitted values for one joining-form item, read through the endpoints that already enforce
// access (the employee record and the document list). Nothing is copied into a new store, and a value the viewer may not
// see is never requested or shown. Verify and Return are offered only when the API says this viewer may act AND the
// values have loaded, so HR reviews before deciding.

const BANK_STATUS_LABELS: Record<BankAccountItem["status"], string> = {
  active: "Active",
  pending: "Pending verification",
  replaced: "Replaced",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

/** The message for a submitted item the viewer may not verify, by what it needs. Null when nothing is missing. */
export const blockedVerifyMessage = (key: string): string | null => {
  if (key === "bank") return "Bank verification requires additional bank access permissions.";
  if (key === "statutory") return "Verifying identity numbers requires additional identity-number access permissions.";
  if (key === "dependents") return "Verifying dependents requires additional medical access permissions.";
  if (documentTypeIdOf(key) !== null) return "Verifying a document requires document access.";
  return null;
};

type Loaded<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; message: string };

const failureMessage = (err: unknown): string =>
  err instanceof ApiError && (err.status === 403 || err.status === 404)
    ? "These details are not available to your role."
    : "Could not load the submitted details. Try again.";

const formatAddress = (address: EmployeeAddress | null) =>
  address ? [address.line1, address.line2, address.city, address.state, address.postalCode, address.country].filter(Boolean).join(", ") : <Dash />;

const orDash = (value: string | null | undefined) => value || <Dash />;

const Hidden = ({ what }: { what: string }) => <p className="text-sm text-muted-foreground">{what} are not visible to your role.</p>;

function SectionBody({ itemKey, employee }: { itemKey: JoiningSectionKey; employee: EmployeeDetail }) {
  const { personal } = employee;
  switch (itemKey) {
    case "personal":
      if (!personal) return <Hidden what="Personal details" />;
      return (
        <DetailList>
          <DetailRow label="Full name">{employee.name}</DetailRow>
          <DetailRow label="Father's name">{orDash(personal.fatherName)}</DetailRow>
          <DetailRow label="Date of birth">{personal.dateOfBirth ? formatCalendarDate(personal.dateOfBirth) : <Dash />}</DetailRow>
          <DetailRow label="Gender">{personal.gender ? GENDER_LABELS[personal.gender] : <Dash />}</DetailRow>
          <DetailRow label="Marital status">{personal.maritalStatus ? MARITAL_STATUS_LABELS[personal.maritalStatus] : <Dash />}</DetailRow>
          <DetailRow label="Nationality">{orDash(personal.nationality)}</DetailRow>
        </DetailList>
      );
    case "contact":
      return (
        <DetailList>
          <DetailRow label="Work email">{orDash(employee.email)}</DetailRow>
          <DetailRow label="Mobile">{orDash(employee.phone)}</DetailRow>
          <DetailRow label="Personal email">{orDash(personal?.personalEmail)}</DetailRow>
        </DetailList>
      );
    case "addresses":
      if (!personal) return <Hidden what="Addresses" />;
      return (
        <DetailList>
          <DetailRow label="Current address">{formatAddress(personal.currentAddress)}</DetailRow>
          <DetailRow label="Permanent address">{formatAddress(personal.permanentAddress)}</DetailRow>
        </DetailList>
      );
    case "education": {
      if (!employee.education) return <Hidden what="Education records" />;
      if (employee.education.length === 0) return <p className="text-sm text-muted-foreground">No qualifications submitted.</p>;
      return (
        <ul className="divide-y text-sm">
          {employee.education.map((item) => (
            <li key={item.id} className="min-w-0 py-2 first:pt-0 last:pb-0">
              <p className="font-medium wrap-break-word">{item.institution}</p>
              <p className="text-muted-foreground">
                {[EDUCATION_LEVEL_LABELS[item.level], item.field, item.yearFrom || item.yearTo ? [item.yearFrom ?? "?", item.yearTo ?? "?"].join("–") : null, item.grade]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </li>
          ))}
        </ul>
      );
    }
    case "emergency_contacts": {
      if (!employee.emergencyContacts) return <Hidden what="Emergency contacts" />;
      if (employee.emergencyContacts.length === 0) return <p className="text-sm text-muted-foreground">No emergency contact submitted.</p>;
      return (
        <ul className="divide-y text-sm">
          {employee.emergencyContacts.map((contact) => (
            <li key={contact.id} className="min-w-0 py-2 first:pt-0 last:pb-0">
              <p className="font-medium wrap-break-word">{contact.name}</p>
              <p className="text-muted-foreground">
                {contact.relationship}
                {contact.phone && <> · {contact.phone}</>}
              </p>
            </li>
          ))}
        </ul>
      );
    }
    case "dependents": {
      if (!employee.dependents) return <Hidden what="Dependents" />;
      if (employee.dependents.length === 0) return <p className="text-sm text-muted-foreground">No dependents submitted.</p>;
      return (
        <ul className="divide-y text-sm">
          {employee.dependents.map((dependent) => (
            <li key={dependent.id} className="min-w-0 py-2 first:pt-0 last:pb-0">
              <p className="font-medium wrap-break-word">{dependent.name}</p>
              <p className="text-muted-foreground">
                {dependent.relationship}
                {dependent.dateOfBirth && <> · born {formatCalendarDate(dependent.dateOfBirth)}</>}
                {dependent.isMedicalRelevant && <> · medical cover</>}
              </p>
            </li>
          ))}
        </ul>
      );
    }
    case "bank": {
      // Absent from the record unless the viewer holds `field:bank:read` (the API decides; the panel only shows what came back).
      if (!employee.bankAccounts) return <Hidden what="Bank details" />;
      if (employee.bankAccounts.length === 0) return <p className="text-sm text-muted-foreground">No bank account submitted.</p>;
      return (
        <ul className="divide-y text-sm">
          {employee.bankAccounts.map((account) => (
            <li key={account.id} className="min-w-0 space-y-0.5 py-2 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{account.bankName}</span>
                {account.status === "active" ? (
                  <StatusBadge status="active" label={BANK_STATUS_LABELS[account.status]} />
                ) : (
                  <Badge variant="secondary">{BANK_STATUS_LABELS[account.status]}</Badge>
                )}
                {account.isPrimary && <span className="text-xs text-muted-foreground">Primary</span>}
              </div>
              <p className="font-mono wrap-break-word">{account.accountNumber}</p>
              <p className="text-muted-foreground wrap-break-word">
                {account.holderName} · IFSC <span className="font-mono">{account.ifsc}</span>
                {account.accountType && <> · {ACCOUNT_TYPE_LABELS[account.accountType]}</>}
              </p>
              {account.bankBranch && <p className="text-xs text-muted-foreground wrap-break-word">{account.bankBranch}</p>}
            </li>
          ))}
        </ul>
      );
    }
    case "statutory": {
      if (!employee.statutoryIds) return <Hidden what="Identity numbers" />;
      if (employee.statutoryIds.length === 0) return <p className="text-sm text-muted-foreground">No identity numbers submitted.</p>;
      return (
        <ul className="divide-y text-sm">
          {employee.statutoryIds.map((identifier) => (
            <li key={identifier.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <span className="text-muted-foreground">{STATUTORY_ID_LABELS[identifier.type]}</span>
              <span className="font-mono wrap-break-word">
                {identifier.idNumber}
                {employee.fieldVisibility.statutory_id === "masked" && <span className="ml-2 align-middle"><MaskedBadge /></span>}
              </span>
            </li>
          ))}
        </ul>
      );
    }
  }
}

function DocumentsBody({ typeId, loaded, timeZone }: { typeId: string; loaded: EmployeeDocumentsResponse; timeZone: string }) {
  const [opening, setOpening] = useState<string | null>(null);
  const documents = loaded.items.filter((document) => document.type.id === typeId);
  const open = async (id: string) => {
    setOpening(id);
    try {
      const { url } = await apiClient<DocumentDownloadResponse>(`/api/documents/${id}/download`);
      window.location.assign(url);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not open the document. Try again.");
    } finally {
      setOpening(null);
    }
  };
  if (documents.length === 0) return <p className="text-sm text-muted-foreground">No document uploaded yet.</p>;
  return (
    <ul className="divide-y text-sm">
      {documents.map((document) => (
        <li key={document.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
          <div className="min-w-0 space-y-0.5">
            <p className="font-medium break-all">{document.filename}</p>
            <p className="text-muted-foreground">
              {formatFileSize(document.sizeBytes)} · uploaded {formatDateTime(document.uploadedAt, timeZone)}
              {document.uploadedBy && <> by {document.uploadedBy.name}</>}
              {document.expiresOn && <> · expires {formatCalendarDate(document.expiresOn)}</>}
            </p>
            <StatusBadge status={document.status} label={DOCUMENT_STATUS_LABELS[document.status]} />
            {document.status === "pending_scan" && <p className="text-xs text-muted-foreground">Being scanned. It opens once the scan has finished.</p>}
          </div>
          {document.status === "clean" && (
            <Button variant="outline" size="sm" onClick={() => open(document.id)} disabled={opening !== null} aria-label={`Download ${document.filename}`}>
              <Download /> {opening === document.id ? "Opening…" : "Download"}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function JoiningItemReview({
  employeeId,
  item,
  blocked,
  working,
  timeZone,
  onVerify,
  onReturn,
  onClose,
}: {
  employeeId: string;
  item: JoiningFormItemView;
  /** The viewer may not act on this item, and the reason is shown instead of the buttons. */
  blocked: boolean;
  working: boolean;
  timeZone: string;
  onVerify: () => Promise<boolean>;
  onReturn: (reason: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const isDocument = item.kind === "document";
  const typeId = documentTypeIdOf(item.key);
  const [record, setRecord] = useState<Loaded<EmployeeDetail>>({ state: "loading" });
  const [documents, setDocuments] = useState<Loaded<EmployeeDocumentsResponse>>({ state: "loading" });
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");

  useEffect(() => {
    let ignore = false;
    if (isDocument) {
      apiClient<EmployeeDocumentsResponse>(`/api/documents/employees/${employeeId}`)
        .then((data) => { if (!ignore) setDocuments({ state: "ready", data }); })
        .catch((err) => { if (!ignore) setDocuments({ state: "error", message: failureMessage(err) }); });
    } else {
      apiClient<{ item: EmployeeDetail }>(`/api/core-hr/employees/${employeeId}`)
        .then((body) => { if (!ignore) setRecord({ state: "ready", data: body.item }); })
        .catch((err) => { if (!ignore) setRecord({ state: "error", message: failureMessage(err) }); });
    }
    return () => { ignore = true; };
  }, [employeeId, isDocument]);

  const loaded = isDocument ? documents : record;
  const title = item.label;
  const canAct = item.status === "submitted" && !blocked && loaded.state === "ready";
  const trimmed = reason.trim();

  const submitReturn = async () => {
    if (await onReturn(trimmed)) onClose();
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !working) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {title}
            <StatusBadge status={item.status} label={JOINING_ITEM_STATUS_LABELS[item.status]} />
          </DialogTitle>
          <DialogDescription>
            {item.status === "submitted" ? "Review what the joiner submitted, then verify it or return it with a reason." : item.status === "verified" ? "Verified. Read-only." : item.status === "returned" ? "Returned to the joiner. Read-only until they resubmit." : "Not submitted yet. You can read what is entered so far."}
          </DialogDescription>
        </DialogHeader>

        {item.status === "returned" && item.returnReason && <p className="text-sm">Returned: {item.returnReason}</p>}

        <section aria-label="Submitted details" className="min-w-0">
          {loaded.state === "loading" && <LoadingState variant="cards" count={1} />}
          {loaded.state === "error" && <ErrorState message={loaded.message} />}
          {isDocument && documents.state === "ready" && <DocumentsBody typeId={typeId ?? ""} loaded={documents.data} timeZone={timeZone} />}
          {!isDocument && record.state === "ready" && <SectionBody itemKey={item.key as JoiningSectionKey} employee={record.data} />}
        </section>

        {item.status === "submitted" && (
          <div className="flex flex-col gap-3 border-t pt-4">
            {blocked ? (
              <p className="text-sm text-muted-foreground" role="status">{blockedVerifyMessage(item.key) ?? "You cannot verify this item."}</p>
            ) : loaded.state !== "ready" ? (
              <p className="text-sm text-muted-foreground" role="status">Verify and return are available once the details have loaded.</p>
            ) : returning ? (
              <div className="flex flex-col gap-2">
                <label className="grid gap-1 text-sm">
                  Reason for returning (the joiner sees it on their form)
                  <Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} rows={3} autoFocus />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => { setReturning(false); setReason(""); }} disabled={working}>Back</Button>
                  <Button onClick={submitReturn} disabled={working || trimmed.length < 3}>
                    <RotateCcw /> Return to joiner
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button onClick={async () => { if (await onVerify()) onClose(); }} disabled={working || !canAct}>
                  <CheckCircle2 /> Verify
                </Button>
                <Button variant="outline" onClick={() => setReturning(true)} disabled={working || !canAct}>
                  <RotateCcw /> Return
                </Button>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
