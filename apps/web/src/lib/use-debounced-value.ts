"use client";

import { useEffect, useState } from "react";

/**
 * Calls `apply(value)` once `delayMs` has passed. Returns a cancel function, so the caller can clear the pending
 * call when the input changes again or the component unmounts. Pure timer logic, kept apart from React so it can
 * be tested without a DOM.
 */
export function scheduleDebounced<T>(value: T, delayMs: number, apply: (value: T) => void): () => void {
  const handle = setTimeout(() => apply(value), delayMs);
  return () => clearTimeout(handle);
}

/**
 * The value as it stood `delayMs` after its last change. Use it to gate API requests on typing: the request fires
 * once, after the user pauses, and a stale timer never writes a value that has already been superseded.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => scheduleDebounced(value, delayMs, setDebounced), [value, delayMs]);
  return debounced;
}
