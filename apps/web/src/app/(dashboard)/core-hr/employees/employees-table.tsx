"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, ArrowUpDown, Pencil } from "lucide-react";
import { createColumnHelper, rowSortingFeature, tableFeatures, useTable } from "@tanstack/react-table";
import type { SortingState } from "@tanstack/react-table";
import { EmployeeStatus, type EmployeeListItem, type EmployeeSortKey } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { cn } from "@/lib/utils";

// Sorting, paging and filtering all happen on the server — this table only renders the page it was
// given and reports which header was clicked. The column ids are the API's sort keys.
const features = tableFeatures({ rowSortingFeature });
const columnHelper = createColumnHelper<typeof features, EmployeeListItem>();

const columns = columnHelper.columns([
  columnHelper.accessor("code", {
    id: "code",
    header: "Code",
    cell: (info) => <span className="font-mono text-xs">{info.getValue()}</span>,
  }),
  columnHelper.accessor("name", {
    id: "name",
    header: "Employee",
    cell: (info) => {
      const employee = info.row.original;
      return (
        <Link href={`/core-hr/employees/${employee.id}`} className="block min-w-0 hover:underline">
          <span className="block truncate font-medium">{employee.name}</span>
          <span className="block truncate text-xs font-normal text-muted-foreground">{employee.email ?? "No email"}</span>
        </Link>
      );
    },
  }),
  columnHelper.accessor((row) => row.department?.name ?? "", {
    id: "department",
    header: "Department",
    cell: (info) => info.getValue() || <Dash />,
  }),
  columnHelper.accessor((row) => row.designation?.name ?? "", {
    id: "designation",
    header: "Designation",
    cell: (info) => info.getValue() || <Dash />,
  }),
  columnHelper.accessor((row) => row.manager?.name ?? "", {
    id: "manager",
    header: "Manager",
    cell: (info) => info.getValue() || <Dash />,
  }),
  columnHelper.accessor("joinedAt", {
    id: "joinedAt",
    header: "Joined",
    cell: (info) => formatJoinedDate(info.getValue()),
  }),
  columnHelper.accessor("status", {
    id: "status",
    header: "Status",
    cell: (info) =>
      info.getValue() === EmployeeStatus.Active ? (
        <StatusBadge status="active" label="Active" />
      ) : (
        <Badge variant="secondary">Exited</Badge>
      ),
  }),
]);

function Dash() {
  return <span className="text-muted-foreground">—</span>;
}

// The stored value is a calendar date (UTC midnight), so it's formatted in UTC — converting it to the
// browser's zone could show the previous day.
function formatJoinedDate(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const EMPTY_ROWS: EmployeeListItem[] = [];

function SortIcon({ direction }: { direction: false | "asc" | "desc" }) {
  if (direction === "asc") return <ArrowUp className="size-3.5" />;
  if (direction === "desc") return <ArrowDown className="size-3.5" />;
  return <ArrowUpDown className="size-3.5 opacity-40" />;
}

export function EmployeesTable({
  items,
  sort,
  dir,
  isStale,
  canWrite,
  onSort,
  onEdit,
}: {
  items: EmployeeListItem[] | undefined;
  sort: EmployeeSortKey;
  dir: "asc" | "desc";
  /** True while a newer page is loading and these rows are the previous ones. */
  isStale: boolean;
  canWrite: boolean;
  onSort: (key: EmployeeSortKey) => void;
  onEdit: (employee: EmployeeListItem) => void;
}) {
  const router = useRouter();
  const sorting: SortingState = [{ id: sort, desc: dir === "desc" }];

  const table = useTable({
    features,
    columns,
    data: items ?? EMPTY_ROWS,
    state: { sorting },
    manualSorting: true,
  });

  return (
    <Table className={cn("transition-opacity", isStale && "opacity-60")}>
      <TableHeader>
        {table.getHeaderGroups().map((headerGroup) => (
          <TableRow key={headerGroup.id}>
            {headerGroup.headers.map((header) => {
              const direction = header.column.getIsSorted();
              return (
                <TableHead
                  key={header.id}
                  aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none"}
                >
                  <button
                    type="button"
                    onClick={() => onSort(header.column.id as EmployeeSortKey)}
                    className="-mx-1 inline-flex items-center gap-1 rounded px-1 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <table.FlexRender header={header} />
                    <SortIcon direction={direction} />
                  </button>
                </TableHead>
              );
            })}
            {canWrite && <TableHead className="w-12" />}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => {
          const employee = row.original;
          return (
            <TableRow
              key={row.id}
              className="cursor-pointer"
              onClick={(event) => {
                // Links and buttons inside the row handle their own click.
                if ((event.target as HTMLElement).closest("a, button")) return;
                router.push(`/core-hr/employees/${employee.id}`);
              }}
            >
              {row.getAllCells().map((cell) => (
                <TableCell key={cell.id} className={cell.column.id === "name" ? "max-w-64" : undefined}>
                  <table.FlexRender cell={cell} />
                </TableCell>
              ))}
              {canWrite && (
                <TableCell className="text-right">
                  <Button variant="ghost" size="icon-sm" aria-label={`Edit ${employee.name}`} onClick={() => onEdit(employee)}>
                    <Pencil />
                  </Button>
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
