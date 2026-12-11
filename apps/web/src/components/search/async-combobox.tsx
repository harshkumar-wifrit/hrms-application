"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { cn } from "cn";
import { loadChoices, optionsWithSelected, type Loaded } from "./async-combobox-model";

/** Pause after typing before a search request is sent. Shared by every server-searched picker. */
export const SEARCH_DEBOUNCE_MS = 250;

export type AsyncComboboxProps<T> = {
  id: string;
  value: T | null;
  onChange: (next: T | null) => void;
  /**
   * Loads the choices for `query` (trimmed; "" means the unfiltered first page). The signal is aborted when the query
   * changes again, so a slow earlier response never replaces a newer one.
   */
  fetchOptions: (query: string, signal: AbortSignal) => Promise<T[]>;
  /** A change reloads the choices even when the query is the same (for example, the date range a list is scoped to). */
  refreshKey?: string;
  itemKey: (item: T) => string;
  /** Plain text: the input shows it when an item is selected, and it is the item's search label. */
  itemLabel: (item: T) => string;
  /** The row content in the list. Defaults to `itemLabel`. */
  renderItem?: (item: T) => ReactNode;
  /** Choices never offered, such as the person being edited. The selected value is always kept. */
  isExcluded?: (item: T) => boolean;
  placeholder?: string;
  /** Accessible name, used when no visible <label> is associated with the input. */
  ariaLabel?: string;
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
  showClear?: boolean;
  /** Shown in the list when a finished search has no matches. */
  emptyText?: string;
  debounceMs?: number;
  className?: string;
};

/**
 * A searchable single-select whose choices come from the server, built on the shared Base UI combobox primitives.
 * The list is only what the server returns for the query, so a large directory is never loaded into the browser.
 */
export function AsyncCombobox<T>({
  id,
  value,
  onChange,
  fetchOptions,
  refreshKey,
  itemKey,
  itemLabel,
  renderItem,
  isExcluded,
  placeholder,
  ariaLabel,
  invalid,
  required,
  disabled,
  showClear = true,
  emptyText = "No matches",
  debounceMs = SEARCH_DEBOUNCE_MS,
  className,
}: AsyncComboboxProps<T>) {
  const [typed, setTyped] = useState("");
  const query = typed.trim();
  // An empty query loads at once (the first page); a typed query waits for a pause.
  const debounced = useDebouncedValue(query, query ? debounceMs : 0);

  // The latest fetch function is read through a ref, so an inline arrow from the caller cannot retrigger a load on
  // every render. Loads follow the debounced query and the refresh key only.
  const fetchRef = useRef(fetchOptions);
  useEffect(() => {
    fetchRef.current = fetchOptions;
  });

  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  // A newer query (or refresh) cancels the previous load, so its late response is dropped rather than shown.
  useEffect(() => loadChoices(debounced, (text, signal) => fetchRef.current(text, signal), setLoaded), [debounced, refreshKey]);

  const pending = loaded === null || loaded.query !== debounced;
  const error = loaded?.error ?? null;
  const fetched = loaded?.items ?? [];
  const items = isExcluded ? fetched.filter((item) => !isExcluded(item)) : fetched;
  // The selected value stays in the list even when the current search hides it, or the input would lose its label.
  const options = optionsWithSelected(items, value, itemKey);

  // After a pick the input shows the picked item's label. That is not a new search, so the typed query stays put.
  const onInputValueChange = (next: string) => {
    if (value && next === itemLabel(value)) return;
    setTyped(next);
  };

  return (
    <Combobox
      items={options}
      value={value}
      onValueChange={(next) => onChange((next as T | null) ?? null)}
      onInputValueChange={onInputValueChange}
      itemToStringLabel={itemLabel}
      isItemEqualToValue={(a, b) => itemKey(a) === itemKey(b)}
      filter={null}
      disabled={disabled}
    >
      <ComboboxInput
        id={id}
        placeholder={placeholder}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        required={required}
        disabled={disabled}
        showClear={showClear}
        className={cn("w-full", className)}
      />
      <ComboboxContent>
        {error ? (
          <p role="alert" className="px-2 py-1.5 text-xs text-destructive">{error}</p>
        ) : pending ? (
          <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">Searching…</p>
        ) : null}
        {!pending && !error && <ComboboxEmpty>{emptyText}</ComboboxEmpty>}
        <ComboboxList>
          {(item: T) => (
            <ComboboxItem key={itemKey(item)} value={item}>
              {renderItem ? renderItem(item) : itemLabel(item)}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
