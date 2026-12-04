"use client";

import { useEffect, useState } from "react";
import type { ManagerOption, ManagerOptionsResponse } from "@hrms/shared";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { apiClient } from "@/lib/api-client";

export type ManagerChoice = Pick<ManagerOption, "id" | "name"> & { code?: string };

const SEARCH_DEBOUNCE_MS = 250;
const MANAGERS_ENDPOINT = "/api/core-hr/employees/managers";

/**
 * Searchable select over the tenant's active employees. Matching happens on the server (name or
 * code), so a company with thousands of people never ships its whole directory to the browser.
 * `endpoint` swaps the list being searched — Settings uses it to offer only employees without a login.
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
  const [search, setSearch] = useState("");
  const [fetched, setFetched] = useState<ManagerChoice[]>([]);

  useEffect(() => {
    let ignore = false;
    const handle = setTimeout(
      () => {
        apiClient<ManagerOptionsResponse>(`${endpoint}?q=${encodeURIComponent(search)}`)
          .then((response) => {
            if (!ignore) setFetched(response.items);
          })
          .catch(() => {
            if (!ignore) setFetched([]);
          });
      },
      search ? SEARCH_DEBOUNCE_MS : 0,
    );

    return () => {
      ignore = true;
      clearTimeout(handle);
    };
  }, [search, endpoint]);

  const items = fetched.filter((item) => item.id !== excludeId);
  // The current manager must stay in the list even when a search hides them, or the input loses its label.
  const options = value && !items.some((item) => item.id === value.id) ? [value, ...items] : items;

  return (
    <Combobox
      items={options}
      value={value}
      onValueChange={(next) => onChange(next ?? null)}
      onInputValueChange={setSearch}
      itemToStringLabel={(item) => item.name}
      isItemEqualToValue={(a, b) => a.id === b.id}
      filter={null}
    >
      <ComboboxInput id={id} placeholder="Search by name or code" showClear aria-invalid={invalid} />
      <ComboboxContent>
        <ComboboxEmpty>No matching employees</ComboboxEmpty>
        <ComboboxList>
          {(item: ManagerChoice) => (
            <ComboboxItem key={item.id} value={item}>
              <span className="truncate">{item.name}</span>
              {item.code && <span className="font-mono text-xs text-muted-foreground">{item.code}</span>}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
