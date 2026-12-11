"use client";

import { useCallback } from "react";
import { AsyncCombobox } from "@/components/search/async-combobox";
import { apiClient } from "@/lib/api-client";

export type EmployeeChoice = { id: string; name: string; code: string };

type EmployeeChoiceResponse = { employees: EmployeeChoice[]; employeesTruncated: boolean };

/** Rows requested per search. The server caps this at 100 and returns at most this many matches. */
export const EMPLOYEE_CHOICE_LIMIT = 50;

/**
 * Employee filter for the attendance register and punch review. Each search asks the server for the matching employees
 * the caller may see on the date range, so the browser never holds the directory. `endpoint` is the matching
 * filter-options route (register or review, which differ in the approval scope they apply).
 */
export function EmployeeChoiceCombobox({
  id,
  endpoint,
  from,
  to,
  value,
  onChange,
  className,
}: {
  id: string;
  endpoint: string;
  from: string;
  to: string;
  value: EmployeeChoice | null;
  onChange: (choice: EmployeeChoice | null) => void;
  className?: string;
}) {
  const fetchEmployees = useCallback(
    async (query: string, signal: AbortSignal): Promise<EmployeeChoice[]> => {
      const params = new URLSearchParams({ from, to, limit: String(EMPLOYEE_CHOICE_LIMIT) });
      if (query) params.set("q", query);
      const response = await apiClient<EmployeeChoiceResponse>(`${endpoint}?${params}`, { signal });
      return response.employees;
    },
    [endpoint, from, to],
  );

  return (
    <AsyncCombobox<EmployeeChoice>
      id={id}
      value={value}
      onChange={onChange}
      fetchOptions={fetchEmployees}
      refreshKey={`${endpoint}|${from}|${to}`}
      itemKey={(item) => item.id}
      itemLabel={(item) => `${item.name} (${item.code})`}
      renderItem={(item) => (
        <>
          <span className="truncate">{item.name}</span>
          <span className="font-mono text-xs text-muted-foreground">{item.code}</span>
        </>
      )}
      placeholder="Search name or code"
      ariaLabel="Employee"
      emptyText="No employees match"
      className={className}
    />
  );
}
