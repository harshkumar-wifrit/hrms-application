"use client";

import { useCallback } from "react";
import type { ManagerOption, ManagerOptionsResponse } from "@hrms/shared";
import { AsyncCombobox } from "@/components/search/async-combobox";
import { apiClient } from "@/lib/api-client";

export type ManagerChoice = Pick<ManagerOption, "id" | "name"> & { code?: string };

const MANAGERS_ENDPOINT = "/api/core-hr/employees/managers";

/**
 * Searchable select over the tenant's active employees. Matching happens on the server (name or code), so a company
 * with thousands of people never ships its whole directory to the browser. `endpoint` swaps the list being searched —
 * Settings uses it to offer only employees without a login. A thin wrapper over the shared AsyncCombobox.
 */
export function ManagerCombobox({
  id,
  value,
  excludeId,
  invalid,
  endpoint = MANAGERS_ENDPOINT,
  onChange,
}: {
  id: string;
  value: ManagerChoice | null;
  /** The employee being edited — they can't report to themselves, so they're not offered. */
  excludeId?: string;
  invalid?: boolean;
  endpoint?: string;
  onChange: (manager: ManagerChoice | null) => void;
}) {
  const fetchManagers = useCallback(
    async (query: string, signal: AbortSignal): Promise<ManagerChoice[]> => {
      const response = await apiClient<ManagerOptionsResponse>(`${endpoint}?q=${encodeURIComponent(query)}`, { signal });
      return response.items;
    },
    [endpoint],
  );

  return (
    <AsyncCombobox<ManagerChoice>
      id={id}
      value={value}
      onChange={onChange}
      fetchOptions={fetchManagers}
      itemKey={(item) => item.id}
      itemLabel={(item) => item.name}
      renderItem={(item) => (
        <>
          <span className="truncate">{item.name}</span>
          {item.code && <span className="font-mono text-xs text-muted-foreground">{item.code}</span>}
        </>
      )}
      isExcluded={(item) => item.id === excludeId}
      placeholder="Search by name or code"
      invalid={invalid}
      emptyText="No matching employees"
    />
  );
}
