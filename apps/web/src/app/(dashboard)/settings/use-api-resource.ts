"use client";

import { useCallback, useEffect, useState } from "react";
import { apiClient, ApiError } from "@/lib/api-client";

export type Failure = { kind: "forbidden" } | { kind: "error"; message: string };

export function describeFailure(err: unknown): Failure {
  if (err instanceof ApiError && err.status === 403) return { kind: "forbidden" };
  return { kind: "error", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };
}

/**
 * GET `path` through the API client and keep the result. Changing `path` refetches (the previous data
 * stays on screen until the new response lands); `reload()` refetches the same path. Every setState
 * runs inside .then/.catch, never synchronously in the effect body. A `null` path requests nothing, for a
 * resource that does not apply yet (no employee chosen) or to this user.
 */
export function useApiResource<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (path === null) return;
    let ignore = false;

    apiClient<T>(path)
      .then((response) => {
        if (ignore) return;
        setData(response);
        setFailure(null);
      })
      .catch((err) => {
        if (!ignore) setFailure(describeFailure(err));
      });

    return () => {
      ignore = true;
    };
  }, [path, version]);

  const reload = useCallback(() => {
    setFailure(null);
    setVersion((current) => current + 1);
  }, []);

  return { data, failure, reload };
}
