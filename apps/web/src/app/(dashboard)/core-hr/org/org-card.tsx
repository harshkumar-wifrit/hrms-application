"use client";

import { useCallback, useEffect, useState } from "react";
import { Network, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { OrgItem, OrgKind, OrgListResponse } from "@hrms/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ModuleLockedState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { capitalize, KIND_PATHS } from "./org-config";
import { OrgNameDialog } from "./org-name-dialog";

type LoadFailure = { kind: "locked" } | { kind: "forbidden" } | { kind: "error"; message: string };

function describeFailure(err: unknown): LoadFailure {
  if (err instanceof ApiError && err.code === "MODULE_LOCKED") return { kind: "locked" };
  if (err instanceof ApiError && err.status === 403) return { kind: "forbidden" };
  return { kind: "error", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };
}

const sortByName = (items: OrgItem[]): OrgItem[] =>
  [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

function employeeCountLabel(count: number): string {
  return `${count} employee${count === 1 ? "" : "s"}`;
}

export function OrgCard({ kind, noun, title }: { kind: OrgKind; noun: string; title: string }) {
  const [items, setItems] = useState<OrgItem[] | null>(null);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  // `editing: null` while the dialog is closed; `{ item: null }` is the Add form, `{ item }` is Rename.
  const [editing, setEditing] = useState<{ item: OrgItem | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<OrgItem | null>(null);

  // Manual refresh after a failed delete / retry click — a plain setState call from an event handler.
  const reload = useCallback(async () => {
    try {
      const response = await apiClient<OrgListResponse>(KIND_PATHS[kind]);
      setItems(sortByName(response.items));
      setFailure(null);
    } catch (err) {
      setFailure(describeFailure(err));
    }
  }, [kind]);

  // Initial fetch — every setState happens inside .then/.catch, never synchronously in the effect body.
  useEffect(() => {
    let ignore = false;

    apiClient<OrgListResponse>(KIND_PATHS[kind])
      .then((response) => {
        if (!ignore) {
          setItems(sortByName(response.items));
          setFailure(null);
        }
      })
      .catch((err) => {
        if (!ignore) setFailure(describeFailure(err));
      });

    return () => {
      ignore = true;
    };
  }, [kind]);

  function handleSaved(saved: OrgItem) {
    setItems((current) => sortByName([...(current ?? []).filter((item) => item.id !== saved.id), saved]));
  }

  async function handleDelete(item: OrgItem) {
    try {
      await apiClient<{ ok: true }>(`${KIND_PATHS[kind]}/${item.id}`, { method: "DELETE" });
      setItems((current) => (current ?? []).filter((existing) => existing.id !== item.id));
      toast.success(`${capitalize(noun)} deleted`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not delete. Try again.");
      // The row may have gained employees (409) or vanished (404) since we loaded it.
      await reload();
    }
  }

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {items ? `${items.length} ${items.length === 1 ? noun : `${noun}s`}` : " "}
        </CardDescription>
        <CardAction>
          <Button size="sm" disabled={!items} onClick={() => setEditing({ item: null })}>
            <Plus /> Add
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent>
        {failure?.kind === "locked" ? (
          <ModuleLockedState className="border-0" />
        ) : failure?.kind === "forbidden" ? (
          <ForbiddenState variant="role" className="border-0" />
        ) : failure ? (
          <ErrorState message={failure.message} onRetry={reload} className="border-0" />
        ) : !items ? (
          <LoadingState count={4} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={Network}
            title={`No ${noun}s yet`}
            description={`Add your first ${noun} so it can be used on employee records.`}
            action={{ label: `Add ${noun}`, onClick: () => setEditing({ item: null }) }}
            className="border-0"
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                {kind === "department" && <TableHead>Department Head</TableHead>}
                <TableHead className="text-right">Employees</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const inUse = item.employeeCount > 0;
                return (
                  <TableRow key={item.id}>
                    <TableCell className="font-medium">{item.name}</TableCell>
                    {kind === "department" && (
                      <TableCell className={cn(!item.head && "text-muted-foreground")}>{item.head?.name ?? "Not assigned"}</TableCell>
                    )}
                    <TableCell className={cn("text-right tabular-nums", !inUse && "text-muted-foreground")}>
                      {item.employeeCount}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={kind === "department" ? `Edit ${item.name}` : `Rename ${item.name}`}
                          onClick={() => setEditing({ item })}
                        >
                          <Pencil />
                        </Button>
                        <DeleteButton item={item} noun={noun} onClick={() => setConfirmDelete(item)} />
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>

      {editing && (
        <OrgNameDialog
          // Remount per target so a rename of A never shows B's leftover text.
          key={editing.item?.id ?? "add"}
          kind={kind}
          noun={noun}
          item={editing.item}
          onClose={() => setEditing(null)}
          onSaved={handleSaved}
        />
      )}

      <AlertDialog open={confirmDelete !== null} onOpenChange={(open) => !open && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {confirmDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This {noun} isn&apos;t used by any employee. It will be removed from your company&apos;s list.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirmDelete) void handleDelete(confirmDelete);
                setConfirmDelete(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function DeleteButton({ item, noun, onClick }: { item: OrgItem; noun: string; onClick: () => void }) {
  if (item.employeeCount === 0) {
    return (
      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${item.name}`} onClick={onClick}>
        <Trash2 />
      </Button>
    );
  }

  // A disabled button swallows pointer events, so the tooltip hangs off a focusable wrapper instead.
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="inline-flex cursor-not-allowed rounded-md" />}>
        <Button variant="ghost" size="icon-sm" disabled aria-label={`Delete ${item.name} (in use)`} className="pointer-events-none">
          <Trash2 />
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        In use by {employeeCountLabel(item.employeeCount)} — reassign them to delete this {noun}.
      </TooltipContent>
    </Tooltip>
  );
}

