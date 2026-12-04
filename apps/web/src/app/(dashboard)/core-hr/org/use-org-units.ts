"use client";

import { useCallback, useEffect, useState } from "react";
import { apiClient, ApiError } from "@/lib/api-client";

export type LoadFailure = { kind: "locked" } | { kind: "forbidden" } | { kind: "error"; message: string };

export function describeFailure(err: unknown): LoadFailure {
  if (err instanceof ApiError && err.code === "MODULE_LOCKED") return { kind: "locked" };
  if (err instanceof ApiError && err.status === 403) return { kind: "forbidden" };
  return { kind: "error", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };
}

/**
 * One card's list. Each card loads and fails on its own, so a failing request leaves the others usable.
 * `refreshKey` lets a sibling card ask for a re-read (renaming a legal entity changes what branches show).
 */
export function useOrgUnits<TItem>(path: string, refreshKey = 0) {
  const [items, setItems] = useState<TItem[] | null>(null);
  const [failure, setFailure] = useState<LoadFailure | null>(null);

  // Manual refresh after a failed action or a Retry click — a plain setState call from an event handler.
  const reload = useCallback(async () => {
    try {
      const response = await apiClient<{ items: TItem[] }>(path);
      setItems(response.items);
      setFailure(null);
    } catch (err) {
      setFailure(describeFailure(err));
    }
  }, [path]);

  // Initial fetch — every setState happens inside .then/.catch, never synchronously in the effect body.
  useEffect(() => {
    let ignore = false;

    apiClient<{ items: TItem[] }>(path)
      .then((response) => {
        if (!ignore) {
          setItems(response.items);
          setFailure(null);
        }
      })
      .catch((err) => {
        if (!ignore) setFailure(describeFailure(err));
      });

    return () => {
      ignore = true;
    };
  }, [path, refreshKey]);

  return { items, setItems, failure, reload };
}
