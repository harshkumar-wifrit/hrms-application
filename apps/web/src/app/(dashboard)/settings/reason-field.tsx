import { REASON_MAX_LENGTH } from "@hrms/shared";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "./field";

/** The "why" every role-administration change needs (PRD §7 rule 6). It ends up on the audit row. */
export function ReasonField({
  id,
  value,
  onChange,
  error,
  label = "Reason",
  hint = "Required. Recorded in the audit log.",
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  error?: string;
  label?: string;
  hint?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      <Textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={REASON_MAX_LENGTH}
        rows={2}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
      />
    </Field>
  );
}
