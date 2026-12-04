"use client";

import { useState } from "react";
import {
  bankAccountCreateSchema,
  bankAccountUpdateSchema,
  STATUTORY_ID_LABELS,
  statutoryIdError,
  statutoryIdInputSchema,
  type BankAccountItem,
  type EmployeeDetail,
  type StatutoryIdItem,
  type StatutoryIdType,
} from "@hrms/shared";
import { Input } from "@/components/ui/input";
import { Field, SectionSheet } from "../form-parts";
import { useSectionSave } from "./use-section-save";

/**
 * Add a bank account (it becomes the primary one and the old one is kept as replaced) or correct an active one. When
 * correcting, the number and IFSC start empty — the page may only hold their last four — and blank keeps what is stored.
 */
export function BankAccountSheet({
  employeeId,
  account,
  onClose,
  onSaved,
}: {
  employeeId: string;
  /** Null to add a new account. */
  account: BankAccountItem | null;
  onClose: () => void;
  onSaved: (item: EmployeeDetail) => void;
}) {
  const [accountNumber, setAccountNumber] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [bankName, setBankName] = useState(account?.bankName ?? "");
  const [holderName, setHolderName] = useState(account?.holderName ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState(account?.effectiveFrom ?? "");
  const { submitting, fieldErrors, formError, save } = useSectionSave({ onSaved, onClose });
  const values = { accountNumber, ifsc, bankName, holderName, effectiveFrom };

  function submit() {
    if (account) {
      void save(bankAccountUpdateSchema, values, {
        method: "PATCH",
        path: `/api/core-hr/employees/${employeeId}/bank-accounts/${account.id}`,
        success: "Bank account corrected",
      });
    } else {
      void save(bankAccountCreateSchema, values, {
        method: "POST",
        path: `/api/core-hr/employees/${employeeId}/bank-accounts`,
        success: "Bank account added",
      });
    }
  }

  const keepHint = account ? `Leave empty to keep the number ending ${account.accountLast4}.` : undefined;

  return (
    <SectionSheet
      title={account ? "Correct bank account" : "Add bank account"}
      description={
        account
          ? "Fix a typo in an active account. To pay salary into a different account, add a new one instead."
          : "Salary goes to this account from the date below. The current account is kept as replaced."
      }
      submitting={submitting}
      formError={formError}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field id="bank-number" label="Account number" hint={keepHint} error={fieldErrors.accountNumber} optional={Boolean(account)}>
        <Input
          id="bank-number"
          inputMode="numeric"
          autoComplete="off"
          value={accountNumber}
          onChange={(event) => setAccountNumber(event.target.value)}
          aria-invalid={Boolean(fieldErrors.accountNumber)}
          className="font-mono"
        />
      </Field>
      <Field id="bank-ifsc" label="IFSC" hint={account ? "Leave empty to keep the stored IFSC." : undefined} error={fieldErrors.ifsc} optional={Boolean(account)}>
        <Input id="bank-ifsc" autoComplete="off" value={ifsc} onChange={(event) => setIfsc(event.target.value)} aria-invalid={Boolean(fieldErrors.ifsc)} className="font-mono uppercase" />
      </Field>
      <Field id="bank-name" label="Bank" error={fieldErrors.bankName}>
        <Input id="bank-name" value={bankName} onChange={(event) => setBankName(event.target.value)} aria-invalid={Boolean(fieldErrors.bankName)} />
      </Field>
      <Field id="bank-holder" label="Account holder" error={fieldErrors.holderName}>
        <Input id="bank-holder" value={holderName} onChange={(event) => setHolderName(event.target.value)} aria-invalid={Boolean(fieldErrors.holderName)} />
      </Field>
      <Field id="bank-from" label="Effective from" error={fieldErrors.effectiveFrom}>
        <Input id="bank-from" type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} aria-invalid={Boolean(fieldErrors.effectiveFrom)} />
      </Field>
    </SectionSheet>
  );
}

const PLACEHOLDERS: Record<StatutoryIdType, string> = { pan: "ABCDE1234F", uan: "100200300400", passport: "A1234567" };

/** Add or correct one identifier. The same number on another employee is refused, naming them by code and masked name. */
export function StatutoryIdSheet({
  employeeId,
  type,
  current,
  onClose,
  onSaved,
}: {
  employeeId: string;
  type: StatutoryIdType;
  current: StatutoryIdItem | null;
  onClose: () => void;
  onSaved: (item: EmployeeDetail) => void;
}) {
  const [idNumber, setIdNumber] = useState("");
  const [expiresOn, setExpiresOn] = useState(current?.expiresOn ?? "");
  const [formatError, setFormatError] = useState<string | null>(null);
  const { submitting, fieldErrors, formError, save } = useSectionSave({ onSaved, onClose });
  const label = STATUTORY_ID_LABELS[type];

  function submit() {
    // The shared per-type check, so a malformed number never leaves the browser.
    const problem = idNumber.trim() ? statutoryIdError(type, idNumber) : `Enter the ${label}`;
    setFormatError(problem);
    if (problem) return;
    void save(statutoryIdInputSchema, { idNumber, expiresOn: type === "passport" ? expiresOn : null }, {
      method: "PUT",
      path: `/api/core-hr/employees/${employeeId}/statutory-ids/${type}`,
      success: `${label} saved`,
    });
  }

  const numberError = formatError ?? fieldErrors.idNumber;

  return (
    <SectionSheet
      title={current ? `Correct ${label}` : `Add ${label}`}
      description="Stored encrypted. People without access to identity numbers see only the last four."
      submitting={submitting}
      formError={formError}
      onSubmit={submit}
      onClose={onClose}
    >
      <Field
        id="statutory-number"
        label={`${label} number`}
        hint={current ? `Currently ends ${current.last4}. Enter the full number to replace it.` : undefined}
        error={numberError}
      >
        <Input
          id="statutory-number"
          autoComplete="off"
          value={idNumber}
          onChange={(event) => setIdNumber(event.target.value)}
          placeholder={PLACEHOLDERS[type]}
          aria-invalid={Boolean(numberError)}
          className="font-mono uppercase"
        />
      </Field>
      {type === "passport" && (
        <Field id="statutory-expiry" label="Expires on" error={fieldErrors.expiresOn} optional>
          <Input id="statutory-expiry" type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} />
        </Field>
      )}
    </SectionSheet>
  );
}
