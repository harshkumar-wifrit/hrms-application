// Spec 40 — self-service profile changes (EMP-004). An employee asks for a change to their own record; every kind here
// goes through the approval engine as a `profile_change` request and changes nothing until it is approved.
//
// Which fields go through approval (PRD EMP-004 names bank, name and statutory IDs; PRD §6.5's user story adds the
// address). Everything else on the record is not self-service in this release: see the classification in
// context/execution/spec-40-field-policy.md. The bodies drop unknown keys, like every other route's.
import { z } from "zod";
import { isMobileOrBlank, MOBILE_ERROR } from "./common.ts";
import { addressSchema, bankAccountCreateSchema, STATUTORY_ID_TYPES, statutoryIdInputSchema, type StatutoryIdType } from "./employee-record.ts";

/** The request type and source type the engine knows profile changes by. */
export const PROFILE_CHANGE_TYPE = "profile_change";

export const PROFILE_CHANGE_KINDS = ["bank_account", "legal_name", "statutory_id", "address"] as const;
export type ProfileChangeKind = (typeof PROFILE_CHANGE_KINDS)[number];

export const PROFILE_CHANGE_LABELS: Record<ProfileChangeKind, string> = {
  bank_account: "Bank account",
  legal_name: "Legal name",
  statutory_id: "Government ID",
  address: "Address",
};

export const PROFILE_CHANGE_STATUSES = ["pending", "sent_back", "approved", "rejected", "withdrawn"] as const;
export type ProfileChangeStatus = (typeof PROFILE_CHANGE_STATUSES)[number];

/** Phone is the only direct self-service edit enabled initially; protected or personal fields require approval. */
export const selfServicePhoneSchema = z.object({
  phone: z
    .string()
    .trim()
    .max(30, "Phone must be 30 characters or fewer")
    .nullable()
    .transform((value) => value || null)
    .refine(isMobileOrBlank, MOBILE_ERROR),
  acknowledgeDuplicate: z.boolean().optional().default(false),
  duplicateReason: z.string().trim().max(500).nullable().optional(),
});
export type SelfServicePhoneInput = z.infer<typeof selfServicePhoneSchema>;

export const profileChangeInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("bank_account"), bankAccount: bankAccountCreateSchema }),
  z.object({
    kind: z.literal("legal_name"),
    name: z.string().trim().min(1, "Enter your legal name").max(200, "Name must be 200 characters or fewer"),
  }),
  z.object({ kind: z.literal("statutory_id"), type: z.enum(STATUTORY_ID_TYPES), statutoryId: statutoryIdInputSchema }),
  z
    .object({ kind: z.literal("address"), currentAddress: addressSchema.nullable(), permanentAddress: addressSchema.nullable() })
    .refine((value) => value.currentAddress !== null || value.permanentAddress !== null, {
      message: "Enter at least one address",
      path: ["currentAddress"],
    }),
]);
export type ProfileChangeInput = z.infer<typeof profileChangeInputSchema>;

/** One line of "what changes": masked where the value is protected, so it is safe for any viewer of the request. */
export type ProfileChangeLine = { label: string; from: string | null; to: string | null };

export type ProfileChangeItem = {
  id: string;
  kind: ProfileChangeKind;
  label: string;
  statutoryType: StatutoryIdType | null;
  status: ProfileChangeStatus;
  /** The approval request behind it; the requests screen opens it for the history and the actions. */
  requestId: string | null;
  lines: ProfileChangeLine[];
  createdAt: string;
  decidedAt: string | null;
};

export type ProfileChangeListResponse = { items: ProfileChangeItem[] };
export type ProfileChangeResponse = { item: ProfileChangeItem };
