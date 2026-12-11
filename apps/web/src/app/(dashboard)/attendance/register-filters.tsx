"use client";

import { useId, type ReactNode } from "react";
import { ChevronDown, Filter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmployeeChoiceCombobox, type EmployeeChoice } from "@/components/attendance/employee-choice-combobox";
import { fieldLabelClass, selectClass } from "@/components/attendance/attendance-ui";
import { DAY_STATUSES, dayFlagLabel, statusLabel } from "@/lib/attendance-ui";
import { cn } from "cn";

export type RegisterFilters = { employeeId: string; status: string; legalEntityId: string; branchId: string; departmentId: string; flag: string };
export const EMPTY_FILTERS: RegisterFilters = { employeeId: "", status: "", legalEntityId: "", branchId: "", departmentId: "", flag: "" };

// The evaluator's flag vocabulary (spec 50); the filter never takes free text.
export const DAY_FLAGS = ["late", "late_cutoff", "early_exit", "missing_check_in", "missing_check_out", "hr_corrected", "regularization_approved",
  "worked_on_holiday", "worked_on_weekly_off", "partial_leave", "duplicate_punch_merged", "incomplete_break", "flex_arrival_compensated"] as const;

export type FilterOptions = { employees: EmployeeChoice[]; employeesTruncated?: boolean; legalEntities: { id: string; name: string }[];
  branches: { id: string; name: string }[]; departments: { id: string; name: string }[] };

/** Which secondary filters a tab actually sends to the API. Only those are offered, so no control is misleading. */
export type FilterScope = { status: boolean; flag: boolean };

/**
 * The chips for the active filters. `employee` is the picked employee (kept in the page so a name survives a reload of
 * the choices); the options list is only a fallback for an employee arriving from a link.
 */
export function activeFilterLabels(filters: RegisterFilters, options: FilterOptions | null, scope: FilterScope, employee: EmployeeChoice | null = null): { key: keyof RegisterFilters; label: string; value: string }[] {
  const chips: { key: keyof RegisterFilters; label: string; value: string }[] = [];
  const named = (list: { id: string; name: string }[] | undefined, id: string) => list?.find((item) => item.id === id)?.name ?? "Selected";
  if (filters.employeeId) chips.push({ key: "employeeId", label: "Employee", value: employee?.name ?? options?.employees.find((item) => item.id === filters.employeeId)?.name ?? "Selected" });
  if (filters.legalEntityId) chips.push({ key: "legalEntityId", label: "Legal entity", value: named(options?.legalEntities, filters.legalEntityId) });
  if (filters.branchId) chips.push({ key: "branchId", label: "Branch", value: named(options?.branches, filters.branchId) });
  if (filters.departmentId) chips.push({ key: "departmentId", label: "Department", value: named(options?.departments, filters.departmentId) });
  if (scope.status && filters.status) chips.push({ key: "status", label: "Status", value: statusLabel(filters.status) });
  if (scope.flag && filters.flag) chips.push({ key: "flag", label: "Flag", value: dayFlagLabel(filters.flag) });
  return chips;
}

export function RegisterToolbar({ dateFields, filters, onFilters, options, optionsError, scope, open, onOpenChange, range, employee, onEmployee }: {
  dateFields: ReactNode;
  filters: RegisterFilters; onFilters: (next: RegisterFilters) => void;
  options: FilterOptions | null; optionsError: string | null; scope: FilterScope;
  open: boolean; onOpenChange: (open: boolean) => void;
  /** The date range the employee choices are limited to (the employees the caller may see on those dates). */
  range: { from: string; to: string };
  employee: EmployeeChoice | null; onEmployee: (choice: EmployeeChoice | null) => void;
}) {
  const panelId = useId();
  const employeeInputId = useId();
  const chips = activeFilterLabels(filters, options, scope, employee);
  const setOne = (key: keyof RegisterFilters, value: string) => onFilters({ ...filters, [key]: value });
  const clear = () => onFilters(EMPTY_FILTERS);
  const hasActive = chips.length > 0;
  return <section aria-label="Attendance filters" className="space-y-2 rounded-xl border bg-card p-3 shadow-xs">
    <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto_auto] md:items-end">
      <div className="flex flex-wrap items-end gap-2">{dateFields}</div>
      <div className="block space-y-1 text-xs font-medium text-muted-foreground md:w-64">
        <label htmlFor={employeeInputId}>Employee</label>
        <EmployeeChoiceCombobox id={employeeInputId} endpoint="/api/attendance/filter-options" from={range.from} to={range.to}
          value={employee} onChange={onEmployee} className="w-full" />
      </div>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="default" aria-expanded={open} aria-controls={panelId} onClick={() => onOpenChange(!open)} className="transition-colors">
          <Filter aria-hidden="true" />Filters{chips.length > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">{chips.length}</span>}
          <ChevronDown aria-hidden="true" className={cn("transition-transform duration-200", open && "rotate-180")} />
        </Button>
        {hasActive && <Button variant="ghost" onClick={clear}>Clear filters</Button>}
      </div>
    </div>
    {chips.length > 0 && <ul aria-label="Active filters" className="flex flex-wrap gap-1.5">{chips.map((chip) => <li key={chip.key}>
      <span className="inline-flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pl-2.5 pr-1 text-xs">
        <span className="text-muted-foreground">{chip.label}:</span><span className="font-medium">{chip.value}</span>
        <button type="button" aria-label={`Remove ${chip.label} filter`} onClick={() => (chip.key === "employeeId" ? onEmployee(null) : setOne(chip.key, ""))} className="rounded-full p-0.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
          <X className="size-3" aria-hidden="true" /></button>
      </span></li>)}</ul>}
    {open && <div id={panelId} className="grid gap-3 border-t pt-3 sm:grid-cols-2 lg:grid-cols-3">
      <label className={fieldLabelClass}>Legal entity<select className={selectClass} value={filters.legalEntityId} onChange={(event) => setOne("legalEntityId", event.target.value)}>
        <option value="">All entities</option>{options?.legalEntities.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className={fieldLabelClass}>Branch<select className={selectClass} value={filters.branchId} onChange={(event) => setOne("branchId", event.target.value)}>
        <option value="">All branches</option>{options?.branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className={fieldLabelClass}>Department<select className={selectClass} value={filters.departmentId} onChange={(event) => setOne("departmentId", event.target.value)}>
        <option value="">All departments</option>{options?.departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {scope.status && <label className={fieldLabelClass}>Status<select className={selectClass} value={filters.status} onChange={(event) => setOne("status", event.target.value)}>
        <option value="">All statuses</option>{DAY_STATUSES.map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}</select></label>}
      {scope.flag && <label className={fieldLabelClass}>Flag<select className={selectClass} value={filters.flag} onChange={(event) => setOne("flag", event.target.value)}>
        <option value="">All flags</option>{DAY_FLAGS.map((value) => <option key={value} value={value}>{dayFlagLabel(value)}</option>)}</select></label>}
    </div>}
    {optionsError && <p role="alert" className="text-sm text-destructive">Filter choices could not be loaded: {optionsError}</p>}
  </section>;
}
