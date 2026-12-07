"use client";

import { Pencil, Plus } from "lucide-react";
import {
  ACCOUNT_TYPE_LABELS,
  EDUCATION_LEVEL_LABELS,
  GENDER_LABELS,
  MARITAL_STATUS_LABELS,
  STATUTORY_ID_LABELS,
  STATUTORY_ID_TYPES,
  type BankAccountItem,
  type EmployeeAddress,
  type EmployeeDetail,
  type StatutoryIdType,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusBadge } from "@/components/status-badge";
import { Dash, DetailList, DetailRow, EditAction, MaskedBadge } from "./detail-list";
import { formatCalendarDate } from "./employee-format";

// The sections of the record beyond the directory fields (spec 34). Each is rendered only when the API sent it — a
// section the viewer may not see is absent from the response, so it never reaches the page at all.

export type SectionEditor =
  | { kind: "personal" }
  | { kind: "education" }
  | { kind: "emergencyContacts" }
  | { kind: "dependents" }
  | { kind: "bank"; account: BankAccountItem | null }
  | { kind: "statutory"; type: StatutoryIdType };

type SectionProps = { employee: EmployeeDetail; onEdit: (editor: SectionEditor) => void };

const formatAddress = (address: EmployeeAddress | null) =>
  address ? [address.line1, address.line2, address.city, address.state, address.postalCode, address.country].filter(Boolean).join(", ") : <Dash />;

const orDash = (value: string | null) => value ?? <Dash />;

/** Personal & contact: the directory's contact fields for everyone, the personal details only when they were sent. */
export function PersonalCard({ employee, onEdit }: SectionProps) {
  const { personal } = employee;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Personal &amp; contact</CardTitle>
        {/* One edit control for the whole section, mobile number included: `canEdit.personal` is the `employee:write` reach
            to this record (own record included only when the grant has `self`), so `none` leaves the section read-only. */}
        {personal && employee.canEdit.personal && <EditAction onClick={() => onEdit({ kind: "personal" })} />}
      </CardHeader>
      <CardContent>
        <DetailList>
          <DetailRow label="Full name">{employee.name}</DetailRow>
          <DetailRow label="Work email">{orDash(employee.email)}</DetailRow>
          <DetailRow label="Mobile">{orDash(employee.phone)}</DetailRow>
          {personal && (
            <>
              <DetailRow label="Father's name">{orDash(personal.fatherName)}</DetailRow>
              <DetailRow label="Personal email">{orDash(personal.personalEmail)}</DetailRow>
              <DetailRow label="Date of birth">{personal.dateOfBirth ? formatCalendarDate(personal.dateOfBirth) : <Dash />}</DetailRow>
              <DetailRow label="Gender">{personal.gender ? GENDER_LABELS[personal.gender] : <Dash />}</DetailRow>
              <DetailRow label="Marital status">{personal.maritalStatus ? MARITAL_STATUS_LABELS[personal.maritalStatus] : <Dash />}</DetailRow>
              <DetailRow label="Nationality">{orDash(personal.nationality)}</DetailRow>
              <DetailRow label="Current address">{formatAddress(personal.currentAddress)}</DetailRow>
              <DetailRow label="Permanent address">{formatAddress(personal.permanentAddress)}</DetailRow>
            </>
          )}
        </DetailList>
      </CardContent>
    </Card>
  );
}

function EmptyLine({ children }: { children: string }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

/** Emergency contacts and dependents. Either card may be absent on its own (dependents need medical access). */
export function FamilyTab({ employee, onEdit }: SectionProps) {
  const { emergencyContacts, dependents } = employee;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {employee.disabilityStatus !== undefined && (
        // Protected (`field:medical`, Add Employee wizard): the API omits the key entirely for a viewer without medical access.
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Disability status {employee.fieldVisibility.medical === "masked" && <MaskedBadge />}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <DetailList>
              <DetailRow label="Status">{employee.disabilityStatus ? employee.disabilityStatus : <Dash />}</DetailRow>
            </DetailList>
          </CardContent>
        </Card>
      )}
      {emergencyContacts && (
        <Card>
          <CardHeader>
            <CardTitle>Emergency contacts</CardTitle>
            {employee.canEdit.emergencyContacts && (
              <EditAction add={emergencyContacts.length === 0} label={emergencyContacts.length === 0 ? "Add" : "Edit"} onClick={() => onEdit({ kind: "emergencyContacts" })} />
            )}
          </CardHeader>
          <CardContent>
            {emergencyContacts.length === 0 ? (
              <EmptyLine>No emergency contact recorded.</EmptyLine>
            ) : (
              <ul className="space-y-3 text-sm">
                {emergencyContacts.map((contact) => (
                  <li key={contact.id} className="min-w-0">
                    <p className="font-medium wrap-break-word">{contact.name}</p>
                    <p className="text-muted-foreground">
                      {contact.relationship}
                      {contact.phone && <> · {contact.phone}</>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
      {dependents && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Dependents {employee.fieldVisibility.medical === "masked" && <MaskedBadge />}
            </CardTitle>
            <CardDescription>Medical-sensitive</CardDescription>
            {employee.canEdit.dependents && employee.fieldVisibility.medical === "full" && (
              <EditAction add={dependents.length === 0} label={dependents.length === 0 ? "Add" : "Edit"} onClick={() => onEdit({ kind: "dependents" })} />
            )}
          </CardHeader>
          <CardContent>
            {dependents.length === 0 ? (
              <EmptyLine>No dependents recorded.</EmptyLine>
            ) : (
              <ul className="space-y-3 text-sm">
                {dependents.map((dependent) => (
                  <li key={dependent.id} className="min-w-0">
                    <p className="font-medium wrap-break-word">{dependent.name}</p>
                    <p className="text-muted-foreground">
                      {dependent.relationship}
                      {dependent.dateOfBirth && <> · born {formatCalendarDate(dependent.dateOfBirth)}</>}
                      {dependent.isMedicalRelevant && <> · medical cover</>}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export function EducationTab({ employee, onEdit }: SectionProps) {
  const education = employee.education ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Education</CardTitle>
        {employee.canEdit.education && (
          <EditAction add={education.length === 0} label={education.length === 0 ? "Add" : "Edit"} onClick={() => onEdit({ kind: "education" })} />
        )}
      </CardHeader>
      <CardContent>
        {education.length === 0 ? (
          <EmptyLine>No qualifications recorded.</EmptyLine>
        ) : (
          <ul className="divide-y text-sm">
            {education.map((item) => (
              <li key={item.id} className="min-w-0 py-3 first:pt-0 last:pb-0">
                <p className="font-medium wrap-break-word">{item.institution}</p>
                <p className="text-muted-foreground">
                  {[
                    EDUCATION_LEVEL_LABELS[item.level],
                    item.field,
                    item.yearFrom || item.yearTo ? [item.yearFrom ?? "?", item.yearTo ?? "?"].join("–") : null,
                    item.grade,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const ACCOUNT_STATUS: Record<BankAccountItem["status"], string> = { active: "Active", pending: "Pending approval", replaced: "Replaced", rejected: "Rejected", withdrawn: "Withdrawn" };

/** Identity numbers and bank accounts. The tab exists only when at least one of the two was sent. */
export function StatutoryBankTab({ employee, onEdit }: SectionProps) {
  const { statutoryIds, bankAccounts } = employee;
  // Correcting a number means typing it in full, so only someone who sees it in full is offered it.
  const canEditIds = employee.canEdit.statutory && employee.fieldVisibility.statutory_id === "full";
  const canEditBank = employee.canEdit.bank;

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {statutoryIds && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Identity numbers {employee.fieldVisibility.statutory_id === "masked" && <MaskedBadge />}
            </CardTitle>
            <CardDescription>Stored encrypted. Aadhaar is not collected.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {STATUTORY_ID_TYPES.map((type) => {
                const item = statutoryIds.find((candidate) => candidate.type === type) ?? null;
                return (
                  <li key={type} className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="text-muted-foreground">{STATUTORY_ID_LABELS[type]}</p>
                      <p className="font-mono wrap-break-word">{item ? item.idNumber : <Dash />}</p>
                      {item?.expiresOn && <p className="text-xs text-muted-foreground">Expires {formatCalendarDate(item.expiresOn)}</p>}
                    </div>
                    {canEditIds && (
                      <Button variant="outline" size="sm" onClick={() => onEdit({ kind: "statutory", type })}>
                        {item ? <Pencil /> : <Plus />} {item ? "Correct" : "Add"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      {bankAccounts && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Bank accounts {employee.fieldVisibility.bank === "masked" && <MaskedBadge />}
            </CardTitle>
            <CardDescription>Salary goes to the primary account.</CardDescription>
            {canEditBank && <EditAction add label="Add" onClick={() => onEdit({ kind: "bank", account: null })} />}
          </CardHeader>
          <CardContent>
            {bankAccounts.length === 0 ? (
              <EmptyLine>No bank account recorded.</EmptyLine>
            ) : (
              <ul className="divide-y text-sm">
                {bankAccounts.map((account) => (
                  <li key={account.id} className="flex flex-wrap items-start justify-between gap-2 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{account.bankName}</span>
                        {account.isPrimary && account.status === "active" ? (
                          <StatusBadge status="active" label="Primary" />
                        ) : (
                          <Badge variant="secondary">{ACCOUNT_STATUS[account.status]}</Badge>
                        )}
                      </div>
                      <p className="font-mono wrap-break-word">{account.accountNumber}</p>
                      <p className="text-muted-foreground wrap-break-word">
                        {account.holderName} · IFSC <span className="font-mono">{account.ifsc}</span>
                      </p>
                      {(account.bankBranch || account.bankBranchAddress || account.accountType) && (
                        <p className="text-xs text-muted-foreground wrap-break-word">
                          {[account.bankBranch, account.bankBranchAddress, account.accountType && ACCOUNT_TYPE_LABELS[account.accountType]]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">From {formatCalendarDate(account.effectiveFrom)}</p>
                    </div>
                    {canEditBank && account.status === "active" && (
                      <Button variant="outline" size="sm" onClick={() => onEdit({ kind: "bank", account })}>
                        <Pencil /> Correct
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
