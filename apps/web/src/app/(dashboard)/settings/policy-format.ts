import type { PolicyScopeType, PolicyTypeDetail, PolicyVersionItem } from "@hrms/shared";

// Everything the Policies tab computes from what the API returns (spec 33). The tab never knows a policy type by name:
// the form is built from the JSON Schema the API generates from the type's Zod schema, so a new type needs no new screen.

type JsonSchemaProperty = {
  type?: string | string[];
  title?: string;
  description?: string;
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: { enum?: unknown[] };
  anyOf?: JsonSchemaProperty[];
};

type JsonSchemaObject = { properties?: Record<string, JsonSchemaProperty> };

export type PolicyFieldKind = "text" | "integer" | "number" | "boolean" | "choice" | "multi-choice";

export type PolicyField = {
  name: string;
  label: string;
  description: string | null;
  kind: PolicyFieldKind;
  /** For `choice`. */
  options: string[];
  min: number | null;
  max: number | null;
  maxLength: number | null;
  nullable: boolean;
};

const propertiesOf = (schema: Record<string, unknown>): [string, JsonSchemaProperty][] =>
  Object.entries((schema as JsonSchemaObject).properties ?? {});

const kindOf = (property: JsonSchemaProperty): PolicyFieldKind | null => {
  if ((property.type === "array" || Array.isArray(property.type) && property.type.includes("array")) && Array.isArray(property.items?.enum)) return "multi-choice";
  if (Array.isArray(property.enum)) return "choice";
  const source = property.anyOf?.find((part) => part.type !== "null") ?? property;
  if (source.type === "string") return "text";
  if (source.type === "integer") return "integer";
  if (source.type === "number") return "number";
  if (source.type === "boolean") return "boolean";
  return null;
};

const humanise = (name: string): string => name.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

/** The settings a person fills in. A fixed value (`schemaVersion`) is not one of them — see {@link fixedValues}. */
export function policyFields(schema: Record<string, unknown>): PolicyField[] {
  return propertiesOf(schema).flatMap(([name, property]) => {
    if ("const" in property) return [];
    const kind = kindOf(property);
    if (!kind) return [];
    const constraints = property.anyOf?.find((part) => part.type !== "null") ?? property;
    return [
      {
        name,
        label: property.title ?? humanise(name),
        description: property.description ?? null,
        kind,
        options: kind === "choice" ? (property.enum ?? []).map(String) : kind === "multi-choice" ? (property.items?.enum ?? []).map(String) : [],
        min: constraints.minimum ?? null,
        max: constraints.maximum ?? null,
        maxLength: constraints.maxLength ?? null,
        nullable: property.anyOf?.some((part) => part.type === "null") ?? false,
      },
    ];
  });
}

/** Settings the schema pins to one value, such as `schemaVersion`. They travel with every config unseen. */
export function fixedValues(schema: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(propertiesOf(schema).flatMap(([name, property]) => ("const" in property ? [[name, property.const]] : [])));
}

export type PolicyFormValues = Record<string, string | boolean | string[]>;

/** A config as the form holds it: text for every input, so a half-typed number is never lost. */
export function toFormValues(fields: readonly PolicyField[], config: Record<string, unknown>): PolicyFormValues {
  return Object.fromEntries(
    fields.map((field) => {
      const value = config[field.name];
      if (field.kind === "boolean") return [field.name, value === true];
      if (field.kind === "multi-choice") return [field.name, Array.isArray(value) ? value.map(String) : []];
      return [field.name, value === null || value === undefined ? "" : String(value)];
    }),
  );
}

/**
 * The config to send. Numbers are converted; an empty or unreadable number is passed on as typed so the server
 * answers with the type's own message ("Use at least 1 digit") instead of the form guessing one.
 */
export function buildConfig(schema: Record<string, unknown>, fields: readonly PolicyField[], values: PolicyFormValues): Record<string, unknown> {
  const config: Record<string, unknown> = { ...fixedValues(schema) };
  for (const field of fields) {
    const value = values[field.name];
    if (field.kind === "boolean") {
      config[field.name] = value === true;
    } else if (field.kind === "multi-choice") {
      config[field.name] = Array.isArray(value) ? value : [];
    } else if (field.kind === "integer" || field.kind === "number") {
      const text = String(value ?? "").trim();
      const parsed = Number(text);
      config[field.name] = text !== "" && Number.isFinite(parsed) ? parsed : field.nullable && text === "" ? null : text;
    } else {
      config[field.name] = String(value ?? "");
    }
  }
  return config;
}

/** "config.prefix" → "prefix"; anything else is not about one setting. */
export function configFieldOf(serverField: string | undefined): string | null {
  return serverField?.startsWith("config.") ? serverField.slice("config.".length) : null;
}

// ─── Scope ───────────────────────────────────────────────────────────────────────────────────────

/** One value for the "Applies to" select: `none`, `entity:<id>` or `branch:<id>`. */
export const scopeValue = (scopeType: PolicyScopeType, scopeId: string | null): string => (scopeType === "none" ? "none" : `${scopeType}:${scopeId ?? ""}`);

export function parseScopeValue(value: string): { scopeType: PolicyScopeType; scopeId: string | null } {
  const [scopeType, ...rest] = value.split(":");
  if (scopeType === "entity" || scopeType === "branch" || scopeType === "group") return { scopeType, scopeId: rest.join(":") || null };
  return { scopeType: "none", scopeId: null };
}

export type ScopeChoice = { value: string; label: string };

/** What "Applies to" offers for a type: the company, and each active legal entity and branch when the type allows them. */
export function scopeChoices(detail: Pick<PolicyTypeDetail, "type" | "scopeOptions">): ScopeChoice[] {
  const { scopes } = detail.type;
  return [
    { value: "none", label: "Whole company" },
    ...(scopes.includes("entity") ? detail.scopeOptions.entities.map((entity) => ({ value: `entity:${entity.id}`, label: `Legal entity · ${entity.name}` })) : []),
    ...(scopes.includes("branch") ? detail.scopeOptions.branches.map((branch) => ({ value: `branch:${branch.id}`, label: `Branch · ${branch.name}` })) : []),
    ...(scopes.includes("group") ? detail.scopeOptions.groups.map((group) => ({ value: `group:${group.id}`, label: `Employee group · ${group.code} · ${group.name}` })) : []),
  ];
}

/**
 * The config a new version of this scope starts from: the scope's own latest published version, else the company's, else the
 * type's defaults. Editing from what is there is how a change stays a change.
 */
export function startingConfig(detail: Pick<PolicyTypeDetail, "versions" | "defaults">, scope: string): Record<string, unknown> {
  const latest = (wanted: string): PolicyVersionItem | undefined =>
    detail.versions.find((version) => version.status === "active" && scopeValue(version.scopeType, version.scopeId) === wanted);
  return (latest(scope) ?? latest("none"))?.config ?? detail.defaults;
}

// ─── Dates and states ────────────────────────────────────────────────────────────────────────────

const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** `2026-11-01` → "1 Nov 2026". The value is a calendar day, so it is never shifted by a time zone. */
export function formatDay(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? isoDate : dayFormat.format(date);
}

/** A stored instant (an audit timestamp) shown as day, month, year and time in the organisation's timezone, never the browser's. */
export function formatDateTimeIn(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, timeZone }).format(date);
}

/** The first day of the month after `isoDate`: where a new version usually starts. */
export function nextMonthStart(isoDate: string): string {
  const [year, month] = isoDate.split("-").map(Number) as [number, number];
  const next = new Date(Date.UTC(year, month, 1));
  return next.toISOString().slice(0, 10);
}

/**
 * The lifecycle label of a version, derived from its status and dates (never stored): Draft, Upcoming (published, not started),
 * Active (in force today), Expired (published, ended), Cancelled (withdrawn before it started).
 */
export type VersionState = "draft" | "active" | "upcoming" | "ended" | "cancelled";

export function versionState(version: Pick<PolicyVersionItem, "status" | "inForce" | "effectiveFrom">, today: string): VersionState {
  if (version.status === "draft") return "draft";
  if (version.status === "cancelled") return "cancelled";
  if (version.inForce) return "active";
  return version.effectiveFrom > today ? "upcoming" : "ended";
}

export const VERSION_STATE_LABELS: Record<VersionState, string> = {
  draft: "Draft",
  active: "Active",
  upcoming: "Upcoming",
  ended: "Expired",
  cancelled: "Cancelled",
};

/** "Ongoing" for an open-ended version; "8 Dec 2026 – 31 Dec 2026" otherwise. A draft shows the day it would start. */
export function versionRange(version: Pick<PolicyVersionItem, "status" | "effectiveFrom" | "effectiveTo">): string {
  if (version.status === "draft") return `Would start ${formatDay(version.effectiveFrom)}`;
  if (version.status === "cancelled") return `Cancelled, was due ${formatDay(version.effectiveFrom)}`;
  if (!version.effectiveTo) return `${formatDay(version.effectiveFrom)} – Ongoing`;
  return `${formatDay(version.effectiveFrom)} – ${formatDay(version.effectiveTo)}`;
}

/** The first and last day of a version, for separate "Effective From" and "Effective To" columns. */
export function versionDates(version: Pick<PolicyVersionItem, "status" | "effectiveFrom" | "effectiveTo">): { from: string; to: string } {
  if (version.status === "draft") return { from: formatDay(version.effectiveFrom), to: "—" };
  return { from: formatDay(version.effectiveFrom), to: version.effectiveTo ? formatDay(version.effectiveTo) : "Ongoing" };
}

/** A setting's value as a person reads it in a before/after comparison. */
export function describeValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (value === "") return "(empty)";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

/** The label of a setting in the type's own words. */
export function labelOfField(schema: Record<string, unknown>, name: string): string {
  const property = (schema as JsonSchemaObject).properties?.[name];
  return property?.title ?? humanise(name);
}
