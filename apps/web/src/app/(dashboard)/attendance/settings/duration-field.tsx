"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Field } from "@/app/(dashboard)/settings/field";

/**
 * Hours and minutes typed by the user; the value handed back is still a whole number of minutes, which is what the shift
 * API stores ("" = not set, so the server applies its own rule). A non-numeric entry is passed on as "NaN" for the server
 * to refuse with its own message.
 */
export function DurationField({
  id,
  label,
  value,
  onChange,
  error,
  hint,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (minutes: string) => void;
  error?: string;
  hint?: string;
  className?: string;
}) {
  const total = value.trim() === "" ? null : Number(value);
  const initial = total === null || !Number.isFinite(total) ? { h: "", m: "" } : { h: String(Math.floor(total / 60)), m: String(total % 60) };
  const [hours, setHours] = useState(initial.h);
  const [minutes, setMinutes] = useState(initial.m);

  const emit = (nextHours: string, nextMinutes: string) => {
    if (nextHours.trim() === "" && nextMinutes.trim() === "") return onChange("");
    const h = nextHours.trim() === "" ? 0 : Number(nextHours);
    const m = nextMinutes.trim() === "" ? 0 : Number(nextMinutes);
    onChange(String(h * 60 + m));
  };

  const described = error ? `${id}-error` : undefined;

  return (
    <Field id={id} label={label} error={error} hint={hint} className={className}>
      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Input
            id={id}
            type="number"
            inputMode="numeric"
            min={0}
            value={hours}
            aria-label={`${label}, hours`}
            aria-invalid={Boolean(error)}
            aria-describedby={described}
            onChange={(e) => {
              setHours(e.target.value);
              emit(e.target.value, minutes);
            }}
          />
          <span className="text-sm text-muted-foreground">h</span>
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Input
            id={`${id}-minutes`}
            type="number"
            inputMode="numeric"
            min={0}
            value={minutes}
            aria-label={`${label}, minutes`}
            aria-invalid={Boolean(error)}
            aria-describedby={described}
            onChange={(e) => {
              setMinutes(e.target.value);
              emit(hours, e.target.value);
            }}
          />
          <span className="text-sm text-muted-foreground">min</span>
        </div>
      </div>
    </Field>
  );
}
