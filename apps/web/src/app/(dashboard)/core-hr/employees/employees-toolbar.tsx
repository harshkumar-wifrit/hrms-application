"use client";

import { useMemo } from "react";
import { Search } from "lucide-react";
import type { EmployeeListQuery, EmployeeOptionsResponse, EmployeeRef, EmployeeStatusFilter } from "@hrms/shared";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const STATUS_FILTERS: { value: EmployeeStatusFilter; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "exited", label: "Exited" },
  { value: "all", label: "All statuses" },
];

const ALL = "all";

const inactiveSuffix = (name: string, active: boolean): string => (active ? name : `${name} (inactive)`);

function OrgFilter({
  label,
  allLabel,
  value,
  items,
  onChange,
}: {
  label: string;
  allLabel: string;
  value: string | undefined;
  items: EmployeeRef[];
  onChange: (id: string | undefined) => void;
}) {
  return (
    <Select value={value ?? ALL} onValueChange={(next) => onChange(next === ALL ? undefined : String(next))}>
      <SelectTrigger className="w-44" aria-label={label}>
        <SelectValue>
          {(selected: string) =>
            selected === ALL ? allLabel : (items.find((item) => item.id === selected)?.name ?? allLabel)
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{allLabel}</SelectItem>
        {items.map((item) => (
          <SelectItem key={item.id} value={item.id}>
            {item.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function EmployeesToolbar({
  query,
  options,
  searchText,
  onSearchTextChange,
  onChange,
}: {
  query: EmployeeListQuery;
  options: EmployeeOptionsResponse | null;
  searchText: string;
  onSearchTextChange: (value: string) => void;
  onChange: (change: Partial<EmployeeListQuery>) => void;
}) {
  // Legal entities are filterable even once deactivated (their employees are still listed); branches follow the
  // chosen entity, and carry their entity's name while several entities share one dropdown.
  const entityChoices = useMemo<EmployeeRef[]>(
    () => (options?.legalEntities ?? []).map((entity) => ({ id: entity.id, name: inactiveSuffix(entity.name, entity.active) })),
    [options],
  );
  const branchChoices = useMemo<EmployeeRef[]>(() => {
    const entities = options?.legalEntities ?? [];
    const entityName = new Map(entities.map((entity) => [entity.id, entity.name]));
    return (options?.branches ?? [])
      .filter((branch) => !query.legalEntityId || branch.legalEntityId === query.legalEntityId)
      .map((branch) => {
        const label = inactiveSuffix(branch.name, branch.active);
        const showEntity = !query.legalEntityId && entities.length > 1;
        return { id: branch.id, name: showEntity ? `${label} · ${entityName.get(branch.legalEntityId) ?? ""}` : label };
      });
  }, [options, query.legalEntityId]);

  return (
    <div className="flex flex-wrap items-center gap-2 border-b p-3">
      <div className="relative w-full sm:w-72">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          placeholder="Search name, code or email"
          value={searchText}
          onChange={(event) => onSearchTextChange(event.target.value)}
          className="pl-8"
          aria-label="Search employees"
        />
      </div>
      <OrgFilter
        label="Department"
        allLabel="All departments"
        value={query.departmentId}
        items={options?.departments ?? []}
        onChange={(departmentId) => onChange({ departmentId })}
      />
      <OrgFilter
        label="Designation"
        allLabel="All designations"
        value={query.designationId}
        items={options?.designations ?? []}
        onChange={(designationId) => onChange({ designationId })}
      />
      <OrgFilter
        label="Legal entity"
        allLabel="All legal entities"
        value={query.legalEntityId}
        items={entityChoices}
        // A branch belongs to one entity, so changing the entity drops the branch filter.
        onChange={(legalEntityId) => onChange({ legalEntityId, branchId: undefined })}
      />
      <OrgFilter
        label="Branch"
        allLabel="All branches"
        value={query.branchId}
        items={branchChoices}
        onChange={(branchId) => onChange({ branchId })}
      />
      <Select value={query.status} onValueChange={(status) => onChange({ status: status as EmployeeStatusFilter })}>
        <SelectTrigger className="w-40" aria-label="Status">
          <SelectValue>
            {(value: EmployeeStatusFilter) => STATUS_FILTERS.find((filter) => filter.value === value)?.label ?? value}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {STATUS_FILTERS.map((filter) => (
            <SelectItem key={filter.value} value={filter.value}>
              {filter.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* Spec 35: the directory as it stood on a date — department, designation, manager and status in force then. */}
      <label className="flex items-center gap-2 text-sm text-muted-foreground">
        As of
        <Input
          type="date"
          value={query.asOf ?? ""}
          onChange={(event) => onChange({ asOf: event.target.value || undefined })}
          className="w-40"
          aria-label="Show the directory as of a date"
        />
      </label>
    </div>
  );
}
