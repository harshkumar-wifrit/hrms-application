// The pure half of the approval engine (spec 37): whether a step's condition matches a request's payload, and what a
// payload may contain. No database, so every rule here is unit-tested directly.
import { APPROVAL_TYPE_NAME, FIELD_GROUPS, type ApprovalCondition, type ApprovalPayloadValue } from "@hrms/shared";
import { protectedFieldNames } from "../field-protection/field-protection-registry.js";

export type ApprovalPayload = Record<string, ApprovalPayloadValue>;

/** A request type or source type name: lower snake case, as stored on every chain and request. */
export const isApprovalTypeName = (value: string): boolean => APPROVAL_TYPE_NAME.test(value);

/**
 * Whether a step with this condition applies to the request. No condition always applies. A field the payload does not
 * carry never matches, so a step guarded by a fact the request lacks is skipped — and recorded as skipped, never
 * silently dropped. Numbers compare as numbers (a numeric string in the payload counts as its number), everything
 * else only for (in)equality.
 */
export const conditionMatches = (condition: ApprovalCondition | undefined, payload: ApprovalPayload): boolean => {
  if (!condition) return true;
  if (!Object.hasOwn(payload, condition.field)) return false;
  const actual = payload[condition.field];
  if (actual === null || actual === undefined) return false;

  const { op, value } = condition;
  if (op === "eq" || op === "neq") {
    const same = typeof value === "number" ? toNumber(actual) === value : String(actual) === String(value);
    return op === "eq" ? same : !same;
  }

  const left = toNumber(actual);
  const right = toNumber(value);
  if (left === null || right === null) return false;
  switch (op) {
    case "gt":
      return left > right;
    case "gte":
      return left >= right;
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
  }
};

const toNumber = (value: ApprovalPayloadValue | string | number | boolean): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/** Words a condition shows in the history: `amount > 50000`. */
export const describeCondition = (condition: ApprovalCondition): string => {
  const symbol = { eq: "=", neq: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤" }[condition.op];
  return `${condition.field} ${symbol} ${String(condition.value)}`;
};

export const PAYLOAD_MAX_KEYS = 40;
export const PAYLOAD_VALUE_MAX_LENGTH = 500;
const PAYLOAD_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;

/** A caller passed a payload the engine will not store — a programming error, never user input. */
export class ApprovalPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalPayloadError";
  }
}

/**
 * The payload as it will be stored: only the facts conditions and the inbox need, as flat string/number/boolean values,
 * and never a protected field (salary, bank, identity numbers, medical, disciplinary — spec 27's registry decides which
 * names those are). A request about a bank change carries "bank details changed", not the account number.
 */
export const cleanPayload = (payload: Readonly<Record<string, unknown>>): ApprovalPayload => {
  const entries = Object.entries(payload);
  if (entries.length > PAYLOAD_MAX_KEYS) throw new ApprovalPayloadError(`An approval payload carries at most ${PAYLOAD_MAX_KEYS} fields`);

  const protectedNames = protectedFieldNames();
  const cleaned: ApprovalPayload = {};
  for (const [key, value] of entries) {
    if (!PAYLOAD_KEY.test(key)) throw new ApprovalPayloadError(`'${key}' is not a valid approval payload field name`);
    if (protectedNames.has(key) || (FIELD_GROUPS as readonly string[]).includes(key)) {
      throw new ApprovalPayloadError(`'${key}' is a protected field and may not be part of an approval request`);
    }
    if (value === null || typeof value === "boolean") cleaned[key] = value;
    else if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new ApprovalPayloadError(`'${key}' must be a finite number`);
      cleaned[key] = value;
    } else if (typeof value === "string") {
      if (value.length > PAYLOAD_VALUE_MAX_LENGTH) throw new ApprovalPayloadError(`'${key}' is longer than ${PAYLOAD_VALUE_MAX_LENGTH} characters`);
      cleaned[key] = value;
    } else {
      throw new ApprovalPayloadError(`'${key}' must be a string, number, boolean or null`);
    }
  }
  return cleaned;
};

/** "profile_change" → "profile change": how a request type reads in a notification and the inbox. */
export const requestTypeLabel = (requestType: string): string => requestType.replaceAll("_", " ");
