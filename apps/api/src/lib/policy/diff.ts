// Pure helpers for showing and recording what a policy change does.
import type { PolicyDiffEntry } from "@hrms/shared";
import { dateOfIso } from "../dates.js";
import type { PolicyConfig } from "./registry.js";
import type { LockedPeriod } from "./period-lock.js";

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The settings that differ between two configs, in the order they appear (the new config's first, then any only the old one had). */
export const diffConfig = (from: PolicyConfig, to: PolicyConfig): PolicyDiffEntry[] => {
  const fields = [...Object.keys(to), ...Object.keys(from).filter((key) => !(key in to))];
  return fields
    .filter((field) => !sameValue(from[field], to[field]))
    .map((field) => ({ field, from: from[field] ?? null, to: to[field] ?? null }));
};

const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** `2026-11-01` → "1 Nov 2026". */
export const formatDay = (isoDate: string): string => dayFormat.format(dateOfIso(isoDate));

/** The refusal for a change that would touch a closed period — it names the period and says what to do. */
export const lockedPeriodMessage = (lock: LockedPeriod): string => {
  const kind = lock.kind === "payroll" ? "Payroll" : "Attendance";
  return (
    `The ${kind.toLowerCase()} period ${formatDay(lock.periodStart)} to ${formatDay(lock.periodEnd)} is closed. ` +
    `A policy change cannot take effect on or before ${formatDay(lock.periodEnd)}; choose a later date or reopen the period first.`
  );
};
