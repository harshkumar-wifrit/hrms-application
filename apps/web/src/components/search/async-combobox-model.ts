// The logic behind AsyncCombobox that does not need React: loading the choices for a query, ignoring a response that a
// newer query has superseded, and keeping the selected value in the list. Kept apart so it can be tested in node.

export type Loaded<T> = { query: string; items: T[]; error: string | null };

export const messageOf = (cause: unknown): string => (cause instanceof Error ? cause.message : "Choices could not be loaded.");

/**
 * Loads the choices for `query` and reports them with `onResult`. The returned function cancels the load: it aborts the
 * request and suppresses the result. A response that arrives after its load was cancelled is dropped, so a slow earlier
 * query can never replace the results of a newer one.
 */
export function loadChoices<T>(
  query: string,
  fetchFn: (query: string, signal: AbortSignal) => Promise<T[]>,
  onResult: (result: Loaded<T>) => void,
): () => void {
  const controller = new AbortController();
  fetchFn(query, controller.signal)
    .then((items) => {
      if (!controller.signal.aborted) onResult({ query, items, error: null });
    })
    .catch((cause: unknown) => {
      if (!controller.signal.aborted) onResult({ query, items: [], error: messageOf(cause) });
    });
  return () => controller.abort();
}

/** The choices to show: the fetched ones, with the selected value added at the top when the search does not return it. */
export function optionsWithSelected<T>(items: T[], value: T | null, itemKey: (item: T) => string): T[] {
  if (!value || items.some((item) => itemKey(item) === itemKey(value))) return items;
  return [value, ...items];
}
