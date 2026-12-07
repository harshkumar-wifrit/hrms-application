"use client";

import { Check, Circle } from "lucide-react";
import { newPasswordSchemaFor, passwordMinLength, passwordPolicyIssue, type PasswordContext } from "@hrms/shared";
import { passwordPolicyMode } from "@/lib/password-policy";

/**
 * What a new password must satisfy, ticked off as the person types. It previews the rules the API enforces again
 * (`@hrms/shared`); the breached-password check can only be done by the server, so it is mentioned, not ticked.
 */
export function PasswordRequirements({ password, context }: { password: string; context?: PasswordContext }) {
  const relaxed = passwordPolicyMode === "relaxed";
  const longEnough = newPasswordSchemaFor(passwordPolicyMode).safeParse(password).success;
  const policyIssue = password.length === 0 || relaxed ? null : passwordPolicyIssue(password, context);
  const rows = [
    { ok: longEnough, label: `At least ${passwordMinLength(passwordPolicyMode)} characters${relaxed ? " (relaxed development policy)" : ""}` },
    ...(relaxed
      ? []
      : [{ ok: password.length > 0 && policyIssue === null, label: policyIssue ?? "Not your email or name, and not a common password" }]),
  ];

  return (
    <ul className="space-y-1 text-xs" aria-live="polite">
      {rows.map((row) => (
        <li key={row.label} className={row.ok ? "flex items-center gap-1.5 text-success" : "flex items-center gap-1.5 text-muted-foreground"}>
          {row.ok ? <Check className="size-3.5" aria-hidden="true" /> : <Circle className="size-3.5" aria-hidden="true" />}
          <span>{row.label}</span>
          <span className="sr-only">{row.ok ? "met" : "not met yet"}</span>
        </li>
      ))}
      {!relaxed && <li className="pl-5 text-muted-foreground">We also check it against passwords known from data breaches.</li>}
    </ul>
  );
}
