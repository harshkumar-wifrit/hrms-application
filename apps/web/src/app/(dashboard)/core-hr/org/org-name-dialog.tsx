"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { departmentInputSchema, OrgKind as OrgKinds, orgNameSchema, type OrgItem, type OrgKind } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { apiClient, ApiError } from "@/lib/api-client";
import { capitalize, KIND_PATHS } from "./org-config";

/**
 * Add (no `item`) or rename (`item`) dialog. Mounted fresh each time it opens, so its state always
 * starts from the props rather than whatever the last open left behind.
 */
export function OrgNameDialog({
  kind,
  noun,
  item,
  onClose,
  onSaved,
}: {
  kind: OrgKind;
  noun: string;
  item: OrgItem | null;
  onClose: () => void;
  onSaved: (saved: OrgItem) => void;
}) {
  const [name, setName] = useState(item?.name ?? "");
  const isDepartment = kind === OrgKinds.Department;
  // Feature 47: who a resignation chain's "Department Head" step routes to. Assigning grants no permission.
  const [head, setHead] = useState<{ id: string; name: string } | null>(item?.head ?? null);
  const [headError, setHeadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsed = isDepartment ? departmentInputSchema.safeParse({ name, headEmployeeId: head?.id ?? null }) : orgNameSchema.safeParse({ name });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Enter a valid name");
      return;
    }
    setError(null);
    setHeadError(null);
    setIsSubmitting(true);

    try {
      const response = item
        ? await apiClient<{ item: OrgItem }>(`${KIND_PATHS[kind]}/${item.id}`, { method: "PATCH", body: parsed.data })
        : await apiClient<{ item: OrgItem }>(KIND_PATHS[kind], { method: "POST", body: parsed.data });

      toast.success(item ? (response.item.name === item.name ? `${capitalize(noun)} saved` : `Renamed to “${response.item.name}”`) : `${capitalize(noun)} added`);
      onSaved(response.item);
      onClose();
    } catch (err) {
      // Every 400 from these endpoints is about the one field (empty/too long/duplicate), so it
      // belongs under the input; anything else (403, 404, 5xx) is not the field's fault.
      if (err instanceof ApiError && err.code === "VALIDATION_ERROR") {
        if (err.field === "headEmployeeId") setHeadError(err.message);
        else setError(err.message);
      } else {
        toast.error(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
        onClose();
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  const inputId = `org-name-${kind}`;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{item ? (isDepartment ? "Edit department" : `Rename ${noun}`) : `Add ${noun}`}</DialogTitle>
            <DialogDescription>Must be unique within your company.</DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <label htmlFor={inputId} className="text-sm font-medium">
              Name
            </label>
            <Input
              id={inputId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${inputId}-error` : undefined}
              autoFocus
            />
            {error && (
              <p id={`${inputId}-error`} className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>

          {isDepartment && <HeadPicker value={head} onChange={setHead} error={headError} />}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}


/**
 * Feature 47: the department head — an active, joined employee of this company (the API checks it again). Uses the
 * existing employee lookup. "No head" is allowed: a resignation step for the department head then goes to HR.
 */
function HeadPicker({
  value,
  onChange,
  error,
}: {
  value: { id: string; name: string } | null;
  onChange: (head: { id: string; name: string } | null) => void;
  error: string | null;
}) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Array<{ id: string; name: string; code?: string }> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const search = async () => {
    try {
      const result = await apiClient<{ items: Array<{ id: string; name: string; code?: string }> }>(
        `/api/core-hr/employees/managers?q=${encodeURIComponent(query.trim())}`,
      );
      setOptions(result.items);
      setFailed(null);
    } catch (err) {
      setFailed(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    }
  };

  return (
    <div className="space-y-1.5 text-sm">
      <span id="department-head-label" className="font-medium">
        Department Head
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <span aria-labelledby="department-head-label" className={value ? "" : "text-muted-foreground"}>
          {value ? value.name : "Not assigned"}
        </span>
        {value && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
            Remove head
          </Button>
        )}
      </div>
      <div className="flex gap-2">
        <Input
          aria-label="Find department head"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void search();
            }
          }}
          placeholder="Name or employee code"
        />
        <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => void search()}>
          Find
        </Button>
      </div>
      {failed && <p className="text-xs text-destructive">{failed}</p>}
      {options && options.length === 0 && <p className="text-xs text-muted-foreground">No employee matches.</p>}
      {options && options.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-auto rounded-md border p-1">
          {options.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                className="w-full rounded px-2 py-1 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => {
                  onChange({ id: person.id, name: person.name });
                  setOptions(null);
                }}
              >
                {person.name}
                {person.code ? <span className="text-xs text-muted-foreground"> · {person.code}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">
        Used by resignation approval steps set to &ldquo;Department Head&rdquo;. It does not give this person any extra access.
      </p>
    </div>
  );
}
