"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { History, UserPlus, Users } from "lucide-react";
import type {
  EmployeeListItem,
  EmployeeListQuery,
  EmployeeListResponse,
  EmployeeOptionsResponse,
  EmployeeSortKey,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ModuleLockedState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatCalendarDate } from "./[id]/employee-format";
import { EmployeeSheet } from "./employee-sheet";
import {
  clearedFilters,
  hasActiveFilters,
  parseEmployeesQuery,
  toApiSearch,
  toUrlSearch,
  withChange,
} from "./employees-query";
import { EmployeesPagination } from "./employees-pagination";
import { EmployeesTable } from "./employees-table";
import { EmployeesToolbar } from "./employees-toolbar";
import { EmployeeExportButton } from "./employee-export-button";

const SEARCH_DEBOUNCE_MS = 300;

type LoadFailure = { kind: "locked" } | { kind: "forbidden" } | { kind: "error"; message: string };

function describeFailure(err: unknown): LoadFailure {
  if (err instanceof ApiError && err.code === "MODULE_LOCKED") return { kind: "locked" };
  if (err instanceof ApiError && err.status === 403) return { kind: "forbidden" };
  return { kind: "error", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };
}

/** The response together with the request it answers, so the page can tell when it is showing a stale page. */
type Loaded = { requestKey: string; response: EmployeeListResponse };

export function EmployeesPage({ canWrite, canExport }: { canWrite: boolean; canExport: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlSearch = searchParams.toString();
  const query = useMemo(() => parseEmployeesQuery(urlSearch), [urlSearch]);

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [options, setOptions] = useState<EmployeeOptionsResponse | null>(null);
  const [reloadCount, setReloadCount] = useState(0);
  // `{ employee: null }` is the Add form, `{ employee }` is Edit; `null` while closed.
  const [sheet, setSheet] = useState<{ employee: EmployeeListItem | null } | null>(null);

  const [searchText, setSearchText] = useState(query.q);
  const [seenQuery, setSeenQuery] = useState(query.q);

  const navigate = useCallback(
    (next: EmployeeListQuery, mode: "push" | "replace" = "push") => {
      const search = toUrlSearch(next);
      const url = search ? `${pathname}?${search}` : pathname;
      if (mode === "replace") router.replace(url, { scroll: false });
      else router.push(url, { scroll: false });
    },
    [pathname, router],
  );

  // Back/forward (or a pasted link) changes the URL's search term; the input follows it. Typing alone
  // never lands here: the debounce below writes the trimmed text to the URL, which then already matches.
  if (query.q !== seenQuery) {
    setSeenQuery(query.q);
    if (query.q !== searchText.trim()) setSearchText(query.q);
  }

  useEffect(() => {
    const next = searchText.trim();
    if (next === query.q) return;
    const handle = setTimeout(() => navigate(withChange(query, { q: next }), "replace"), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [searchText, query, navigate]);

  const apiSearch = toApiSearch(query);
  const requestKey = `${apiSearch}#${reloadCount}`;

  // Every setState below runs inside a .then/.catch, never synchronously in the effect body. A filter
  // change therefore keeps the previous rows (dimmed) until the new page arrives instead of flashing
  // the skeleton; only the very first load shows one.
  useEffect(() => {
    let ignore = false;

    apiClient<EmployeeListResponse>(`/api/core-hr/employees?${apiSearch}`)
      .then((response) => {
        if (ignore) return;
        const lastPage = Math.max(1, Math.ceil(response.total / response.pageSize));
        // A stale link (or rows that just left the filter) can point past the last page — go to it.
        if (response.page > lastPage) {
          navigate({ ...query, page: lastPage }, "replace");
          return;
        }
        setLoaded({ requestKey, response });
        setFailure(null);
      })
      .catch((err) => {
        if (!ignore) setFailure(describeFailure(err));
      });

    return () => {
      ignore = true;
    };
  }, [apiSearch, requestKey, navigate, query]);

  useEffect(() => {
    let ignore = false;

    apiClient<EmployeeOptionsResponse>("/api/core-hr/employees/options")
      .then((response) => {
        if (!ignore) setOptions(response);
      })
      // The list request reports the real failure (locked, forbidden…); filters just stay empty.
      .catch(() => undefined);

    return () => {
      ignore = true;
    };
  }, [reloadCount]);

  const reload = useCallback(() => {
    setFailure(null);
    setReloadCount((count) => count + 1);
  }, []);

  function handleSort(key: EmployeeSortKey) {
    const dir = query.sort === key && query.dir === "asc" ? "desc" : "asc";
    navigate(withChange(query, { sort: key, dir }));
  }

  const response = loaded?.response;
  const isStale = loaded !== null && loaded.requestKey !== requestKey;
  const isFiltered = hasActiveFilters(query);
  // A past (or future) view of the directory is read-only: changes are made to today's record.
  const asOf = query.asOf;
  const canEditHere = canWrite && !asOf;

  return (
    <div className="space-y-6 p-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Employees</h1>
          <p className="text-sm text-muted-foreground">
            {response ? `${response.total} ${response.total === 1 ? "employee" : "employees"}` : "Your company's directory."}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {canExport && !asOf && <EmployeeExportButton search={apiSearch.replace(/(?:^|&)pageSize=\d+/, "").replace(/(?:^|&)page=\d+/, "")} />}
          {canEditHere && (
            <Button render={<Link href="/core-hr/employees/new" />} nativeButton={false}>
              <UserPlus /> Add employee
            </Button>
          )}
        </div>
      </div>

      {asOf && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 p-3 text-sm">
          <p className="flex items-center gap-2">
            <History className="size-4 shrink-0 text-muted-foreground" />
            <span>
              Showing the directory as it stood on <span className="font-medium">{formatCalendarDate(asOf)}</span> — read-only.
            </span>
          </p>
          <Button variant="outline" size="sm" onClick={() => navigate(withChange(query, { asOf: undefined }))}>
            Back to today
          </Button>
        </div>
      )}

      <div className="rounded-xl border">
        <EmployeesToolbar
          query={query}
          options={options}
          searchText={searchText}
          onSearchTextChange={setSearchText}
          onChange={(change) => navigate(withChange(query, change))}
        />

        {failure?.kind === "locked" ? (
          <ModuleLockedState className="m-4" />
        ) : failure?.kind === "forbidden" ? (
          <ForbiddenState variant="role" className="m-4" />
        ) : failure ? (
          <ErrorState message={failure.message} onRetry={reload} className="m-4" />
        ) : !response ? (
          <LoadingState className="p-4" />
        ) : response.total === 0 ? (
          isFiltered ? (
            <EmptyState
              icon={Users}
              title="No employees match"
              description="Try a different search or clear the filters."
              action={{ label: "Clear filters", onClick: () => navigate(clearedFilters(query)) }}
              className="m-4"
            />
          ) : (
            <EmptyState
              icon={Users}
              title={asOf ? "No one had joined by then" : "No employees yet"}
              description={
                asOf
                  ? "Pick a later date, or go back to today."
                  : canWrite
                    ? "Add your first employee to start building the directory."
                    : "No one reports to you yet."
              }
              action={canEditHere ? { label: "Add employee", onClick: () => router.push("/core-hr/employees/new") } : undefined}
              className="m-4"
            />
          )
        ) : (
          <>
            <EmployeesTable
              items={response.items}
              sort={query.sort}
              dir={query.dir}
              isStale={isStale}
              canWrite={canEditHere}
              onSort={handleSort}
              onEdit={(employee) => setSheet({ employee })}
            />
            <EmployeesPagination
              page={response.page}
              pageSize={response.pageSize}
              total={response.total}
              onPageChange={(page) => navigate(withChange(query, { page }))}
              onPageSizeChange={(pageSize) => navigate(withChange(query, { pageSize }))}
            />
          </>
        )}
      </div>

      {sheet && (
        <EmployeeSheet
          // Remount per target so editing A never shows B's leftover text.
          key={sheet.employee?.id ?? "add"}
          employee={sheet.employee}
          options={options}
          onClose={() => setSheet(null)}
          onSaved={reload}
        />
      )}
    </div>
  );
}
