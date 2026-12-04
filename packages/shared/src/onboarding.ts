import { z } from "zod";
import { calendarDate, optionalText, reasonSchema } from "./common.ts";
import {
  addressSchema,
  bankAccountCreateSchema,
  dependentsInputSchema,
  educationInputSchema,
  emergencyContactsInputSchema,
  employeePersonalInputSchema,
  STATUTORY_ID_TYPES,
  statutoryIdInputSchema,
  type StatutoryIdType,
} from "./employee-record.ts";

// ─────────── Spec 46: onboarding, joining form and module tasks ───────────
// ONB-001 (joining form + verification), ONB-002 (templates, [Config]), AU-07 (bundle on joining confirmation),
// TSK-006 (module-generated tasks in one list), NT-19 (task assigned / overdue).

// ─── Pre-joining access ──────────────────────────────────────────────────────────────────────────

/**
 * What a signed-in employee may reach, derived from their `join` event and their joining (spec 46):
 * - `full`: joined (or never went through a joining) — the normal product.
 * - `pre_joining`: the joining date is after today — only the joining form, their own notifications.
 * - `awaiting_confirmation`: the date has come but HR has not confirmed the joining — still restricted.
 * - `cancelled`: the joining was cancelled — nothing.
 */
export const JOINING_ACCESS_STATES = ["full", "pre_joining", "awaiting_confirmation", "cancelled"] as const;
export type JoiningAccessState = (typeof JOINING_ACCESS_STATES)[number];

/** The 403 code every gated route answers for a restricted joiner. The web sends them to the joining form. */
export const PRE_JOINING_RESTRICTED = "PRE_JOINING_RESTRICTED";
export const JOINING_FORM_PATH = "/ess/joining";

export type SessionJoining = { state: JoiningAccessState; joiningDate: string | null };

// ─── Joining form items ──────────────────────────────────────────────────────────────────────────

export const JOINING_SECTION_KEYS = [
  "personal",
  "contact",
  "addresses",
  "education",
  "emergency_contacts",
  "dependents",
  "bank",
  "statutory",
] as const;
export type JoiningSectionKey = (typeof JOINING_SECTION_KEYS)[number];

export const JOINING_SECTION_LABELS: Record<JoiningSectionKey, string> = {
  personal: "Personal details",
  contact: "Contact",
  addresses: "Addresses",
  education: "Education",
  emergency_contacts: "Emergency contacts",
  dependents: "Dependents",
  bank: "Bank account",
  statutory: "Identity numbers",
};

/** A mandatory document's item key: `document:<documentTypeId>`. */
export const DOCUMENT_ITEM_PREFIX = "document:";
export const documentItemKey = (typeId: string): string => `${DOCUMENT_ITEM_PREFIX}${typeId}`;
export const isJoiningSectionKey = (key: string): key is JoiningSectionKey => (JOINING_SECTION_KEYS as readonly string[]).includes(key);

export const JOINING_ITEM_STATUSES = ["not_started", "submitted", "verified", "returned"] as const;
export type JoiningItemStatus = (typeof JOINING_ITEM_STATUSES)[number];
export const JOINING_ITEM_STATUS_LABELS: Record<JoiningItemStatus, string> = {
  not_started: "Not started",
  submitted: "Submitted",
  verified: "Verified",
  returned: "Returned",
};

// Section payloads: each is the spec 34 schema of that part of the record, so the same validation applies.
export const joiningPersonalSchema = employeePersonalInputSchema.pick({
  dateOfBirth: true,
  gender: true,
  maritalStatus: true,
  nationality: true,
  fatherName: true,
});
export const joiningContactSchema = z.object({
  phone: z.string().trim().max(30, "Phone must be 30 characters or fewer").nullish().transform((value) => value || null),
  personalEmail: employeePersonalInputSchema.shape.personalEmail,
  acknowledgeDuplicate: z.boolean().optional().default(false),
  duplicateReason: optionalText(500, "Reason must be 500 characters or fewer"),
});
export const joiningAddressesSchema = z.object({
  currentAddress: addressSchema.nullish().transform((value) => value ?? null),
  permanentAddress: addressSchema.nullish().transform((value) => value ?? null),
});
export const joiningStatutorySchema = z.object({
  items: z
    .array(statutoryIdInputSchema.extend({ type: z.enum(STATUTORY_ID_TYPES, { message: "Choose an identifier type" }) }))
    .min(1, "Enter at least one identity number")
    .max(STATUTORY_ID_TYPES.length, "Each identifier type may be entered once")
    .refine((items) => new Set(items.map((item) => item.type)).size === items.length, "Each identifier type may be entered once"),
});

export const JOINING_SECTION_SCHEMAS = {
  personal: joiningPersonalSchema,
  contact: joiningContactSchema,
  addresses: joiningAddressesSchema,
  education: educationInputSchema,
  emergency_contacts: emergencyContactsInputSchema,
  dependents: dependentsInputSchema,
  bank: bankAccountCreateSchema,
  statutory: joiningStatutorySchema,
} as const satisfies Record<JoiningSectionKey, z.ZodType>;

export type JoiningSectionInput = { [K in JoiningSectionKey]: z.input<(typeof JOINING_SECTION_SCHEMAS)[K]> };

/** HR returns an item with a reason; the joiner sees it on the form. */
export const joiningItemReturnSchema = z.object({ reason: reasonSchema });
export type JoiningItemReturnInput = z.infer<typeof joiningItemReturnSchema>;

/** One item of a joining form as the joiner and HR see it. Never carries a protected value. */
export type JoiningFormItemView = {
  key: string;
  label: string;
  kind: "section" | "document";
  status: JoiningItemStatus;
  submittedAt: string | null;
  verifiedAt: string | null;
  returnedAt: string | null;
  returnReason: string | null;
  /** Whether the joiner has entered anything for it yet (a section with data, a document uploaded). */
  hasData: boolean;
  /** HR only: whether the viewer may verify or return it (bank, identity numbers and dependents also need their field permission). */
  canVerify?: boolean;
};

/** The joiner's own values, as on their own record: identity numbers and the account number masked. */
export type JoiningOwnValues = {
  personal: z.infer<typeof joiningPersonalSchema>;
  contact: { phone: string | null; personalEmail: string | null };
  addresses: z.infer<typeof joiningAddressesSchema>;
  education: z.infer<typeof educationInputSchema>["items"];
  emergencyContacts: z.infer<typeof emergencyContactsInputSchema>["items"];
  dependents: z.infer<typeof dependentsInputSchema>["items"];
  /** The dependents list was recorded by HR (not on this form): the form shows it but cannot replace it. */
  dependentsRecordedByHr: boolean;
  bank: { bankName: string; holderName: string; accountLast4: string; status: "pending" | "active"; effectiveFrom: string } | null;
  /**
   * `recordedByHr`: recorded by someone other than the joiner (HR, the wizard, an import) — shown, never replaceable from
   * the form. A number the joiner entered is theirs to correct until HR verifies the item (its status says which).
   */
  statutory: { type: StatutoryIdType; last4: string; expiresOn: string | null; recordedByHr: boolean }[];
};

export type JoiningDocumentType = { id: string; name: string; requiresExpiry: boolean };

/** `GET /api/ess/joining` */
export type MyJoiningResponse = {
  employee: { id: string; name: string; code: string };
  joiningDate: string;
  status: JoiningStatus;
  /** The last day the form can be changed; after it, changes go through self-service requests. */
  formClosesOn: string;
  formOpen: boolean;
  items: JoiningFormItemView[];
  values: JoiningOwnValues;
  documentTypes: JoiningDocumentType[];
};

// ─── Joinings (HR) ───────────────────────────────────────────────────────────────────────────────

export const JOINING_STATUSES = ["pending", "confirmed", "cancelled"] as const;
export type JoiningStatus = (typeof JOINING_STATUSES)[number];
export const JOINING_STATUS_LABELS: Record<JoiningStatus, string> = {
  pending: "Awaiting confirmation",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
};

export type JoinerListItem = {
  employeeId: string;
  name: string;
  code: string;
  department: string | null;
  designation: string | null;
  joiningDate: string;
  status: JoiningStatus;
  /** Joining-form items verified / total. */
  formVerified: number;
  formTotal: number;
  /** Items waiting for HR. */
  formSubmitted: number;
  /** Bundle tasks done / total (0/0 before confirmation). */
  tasksDone: number;
  tasksTotal: number;
  tasksOverdue: number;
};

export type JoinerListResponse = { items: JoinerListItem[]; today: string };

export const joinerListQuerySchema = z.object({
  status: z.enum([...JOINING_STATUSES, "all"]).optional().default("pending"),
});

export type TaskView = {
  id: string;
  title: string;
  description: string | null;
  subject: { employeeId: string; name: string; code: string };
  owner: { type: TaskOwnerType; label: string; fallback: boolean };
  dueDate: string | null;
  status: TaskStatus;
  overdue: boolean;
  completedAt: string | null;
  completedBy: string | null;
  note: string | null;
  cancelReason: string | null;
  sourceType: string;
  /** Where to act on it, e.g. the joining form for a joiner's own item. */
  link: string | null;
  /** The viewer owns it (or is in its pool) and it is open. */
  canComplete: boolean;
};

export type JoinerDetailResponse = {
  joiner: JoinerListItem & { cancelReason: string | null; probationEndDate: string | null; probationEndDateManual: boolean };
  formClosesOn: string;
  items: JoiningFormItemView[];
  bundle: { id: string; title: string; templateName: string | null; templateVersion: number | null; tasks: TaskView[] } | null;
  /** What a confirmation would create right now (template and items), so HR sees it before confirming. */
  preview: OnboardingPreview | null;
  /** HR actions that apply now, e.g. "no probation policy applies — type the end date". */
  actions: string[];
  canConfirm: boolean;
  canCancel: boolean;
  /** A pending joining, or a confirmed one whose date is still ahead: HR may move the joining date (46-21). */
  canReschedule: boolean;
};

export const joiningCancelSchema = z.object({ reason: reasonSchema });
export type JoiningCancelInput = z.infer<typeof joiningCancelSchema>;

/** HR moves a pending or confirmed-but-not-yet-due joining to a new date (spec 46 §7, decision 46-21). */
export const joiningRescheduleSchema = z.object({ joiningDate: calendarDate, reason: reasonSchema });
export type JoiningRescheduleInput = z.infer<typeof joiningRescheduleSchema>;

/** HR types a probation end date (kept over the policy), or clears it (`null`) so the policy applies again on day one. */
export const probationEndDateSchema = z.object({
  probationEndDate: z
    .string()
    .trim()
    .nullable()
    .refine((value) => value === null || calendarDate.safeParse(value).success, "Enter a real calendar date"),
  reason: reasonSchema,
});
export type ProbationEndDateInput = z.infer<typeof probationEndDateSchema>;

// ─── Onboarding templates (ONB-002) ──────────────────────────────────────────────────────────────

export const ONBOARDING_MATCH_TYPES = ["all", "entity", "department", "designation"] as const;
export type OnboardingMatchType = (typeof ONBOARDING_MATCH_TYPES)[number];
export const ONBOARDING_MATCH_LABELS: Record<OnboardingMatchType, string> = {
  all: "Whole company",
  entity: "Legal entity",
  department: "Department",
  designation: "Designation",
};
/** Higher wins: the most specific matching template is used, never a merge. */
export const ONBOARDING_MATCH_PRIORITY: Record<OnboardingMatchType, number> = { all: 0, entity: 1, department: 2, designation: 3 };

export const ONBOARDING_OWNER_TYPES = ["manager", "role", "user", "joiner"] as const;
export type OnboardingOwnerType = (typeof ONBOARDING_OWNER_TYPES)[number];
export const ONBOARDING_OWNER_LABELS: Record<OnboardingOwnerType, string> = {
  manager: "The joiner's manager",
  role: "Everyone holding a role",
  user: "A named person",
  joiner: "The joiner",
};

export const DUE_OFFSET_MIN = -365;
export const DUE_OFFSET_MAX = 365;
export const REMINDER_LEAD_MAX = 60;
export const TEMPLATE_ITEMS_MAX = 50;

const idText = z.string().trim().min(1).max(100);

export const onboardingOwnerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("manager") }),
  z.object({ type: z.literal("role"), roleId: idText }),
  z.object({ type: z.literal("user"), userId: idText }),
  z.object({ type: z.literal("joiner") }),
]);
export type OnboardingOwner = z.infer<typeof onboardingOwnerSchema>;

export const onboardingTemplateItemSchema = z.object({
  /** Stable within the template; keeps a task's identity across versions. Letters, digits, dash, underscore. */
  key: z.string().trim().regex(/^[a-z0-9_-]{1,40}$/, "Item keys use lower-case letters, digits, - and _"),
  title: z.string().trim().min(1, "Enter a title").max(200, "Title must be 200 characters or fewer"),
  description: optionalText(1000, "Description must be 1000 characters or fewer"),
  owner: onboardingOwnerSchema,
  dueOffsetDays: z
    .number({ message: "Enter the due day relative to joining" })
    .int("Use whole days")
    .min(DUE_OFFSET_MIN, `At most ${-DUE_OFFSET_MIN} days before joining`)
    .max(DUE_OFFSET_MAX, `At most ${DUE_OFFSET_MAX} days after joining`),
  reminderLeadDays: z
    .number({ message: "Enter the reminder lead time" })
    .int("Use whole days")
    .min(0, "The reminder cannot be after the due date")
    .max(REMINDER_LEAD_MAX, `At most ${REMINDER_LEAD_MAX} days ahead`),
});
export type OnboardingTemplateItem = z.infer<typeof onboardingTemplateItemSchema>;

export const onboardingTemplateItemsSchema = z
  .array(onboardingTemplateItemSchema)
  .max(TEMPLATE_ITEMS_MAX, `At most ${TEMPLATE_ITEMS_MAX} items`)
  .refine((items) => new Set(items.map((item) => item.key)).size === items.length, "Two items share a key");

const templateName = z.string().trim().min(1, "Name the template").max(120, "Name must be 120 characters or fewer");

export const onboardingTemplateCreateSchema = z
  .object({
    name: templateName,
    matchType: z.enum(ONBOARDING_MATCH_TYPES, { message: "Choose who this template is for" }),
    matchId: z.string().trim().max(100).nullish().transform((value) => (value ? value : null)),
  })
  .superRefine((value, ctx) => {
    if (value.matchType === "all" && value.matchId !== null) ctx.addIssue({ code: "custom", path: ["matchId"], message: "A company-wide template has no target" });
    if (value.matchType !== "all" && value.matchId === null) {
      ctx.addIssue({ code: "custom", path: ["matchId"], message: `Choose the ${ONBOARDING_MATCH_LABELS[value.matchType].toLowerCase()}` });
    }
  });
export type OnboardingTemplateCreateInput = z.infer<typeof onboardingTemplateCreateSchema>;

/** Saves the draft (creating it from the published items when there is none). */
export const onboardingDraftSchema = z.object({
  name: templateName.optional(),
  items: onboardingTemplateItemsSchema,
  changeReason: optionalText(500, "Reason must be 500 characters or fewer"),
});
export type OnboardingDraftInput = z.infer<typeof onboardingDraftSchema>;

export const onboardingPublishSchema = z.object({ changeReason: reasonSchema });
export type OnboardingPublishInput = z.infer<typeof onboardingPublishSchema>;

export const onboardingArchiveSchema = z.object({ reason: reasonSchema });

export type OnboardingTemplateVersionView = {
  id: string;
  version: number;
  status: "draft" | "published" | "superseded";
  items: OnboardingTemplateItem[];
  changeReason: string | null;
  createdBy: string;
  createdAt: string;
  publishedBy: string | null;
  publishedAt: string | null;
};

export type OnboardingTemplateSummary = {
  id: string;
  name: string;
  matchType: OnboardingMatchType;
  matchId: string | null;
  matchLabel: string;
  publishedVersion: number | null;
  itemCount: number;
  hasDraft: boolean;
  archived: boolean;
};

export type OnboardingTemplateDetail = OnboardingTemplateSummary & { versions: OnboardingTemplateVersionView[] };

export type OnboardingOptions = {
  entities: { id: string; name: string }[];
  departments: { id: string; name: string }[];
  designations: { id: string; name: string }[];
  roles: { id: string; name: string }[];
  users: { id: string; name: string }[];
};

export type OnboardingTemplateListResponse = { items: OnboardingTemplateSummary[]; options: OnboardingOptions; joiningFormDays: number };

/** Preview: the tasks a sample joiner would get. `items` defaults to the template's draft, else its published version. */
export const onboardingPreviewSchema = z.object({
  templateId: z.string().trim().min(1).max(100).optional(),
  items: onboardingTemplateItemsSchema.optional(),
  sample: z.object({
    joiningDate: z.string().trim().refine((value) => calendarDate.safeParse(value).success, "Enter a real calendar date"),
    legalEntityId: z.string().trim().max(100).nullish().transform((value) => value ?? null),
    departmentId: z.string().trim().max(100).nullish().transform((value) => value ?? null),
    designationId: z.string().trim().max(100).nullish().transform((value) => value ?? null),
  }),
});
export type OnboardingPreviewInput = z.infer<typeof onboardingPreviewSchema>;

export type OnboardingPreviewTask = { key: string; title: string; ownerLabel: string; dueDate: string; reminderOn: string | null };
export type OnboardingPreview = {
  template: { id: string; name: string; version: number | null; matchLabel: string } | null;
  tasks: OnboardingPreviewTask[];
};

export const onboardingSettingsSchema = z.object({
  joiningFormDays: z.number({ message: "Enter a number of days" }).int("Use whole days").min(0, "Use 0 or more days").max(365, "At most 365 days"),
  reason: reasonSchema,
});
export type OnboardingSettingsInput = z.infer<typeof onboardingSettingsSchema>;

// ─── Tasks (TSK-006) ─────────────────────────────────────────────────────────────────────────────

export const TASK_STATUSES = ["open", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_OWNER_TYPES = ["user", "role_pool", "joiner"] as const;
export type TaskOwnerType = (typeof TASK_OWNER_TYPES)[number];

export const TASK_SOURCE_TYPES = { onboarding: "onboarding", joiningForm: "joining_form" } as const;

export const taskListQuerySchema = z.object({ status: z.enum(["open", "done", "all"]).optional().default("open") });
export const taskCompleteSchema = z.object({ note: optionalText(1000, "Note must be 1000 characters or fewer") });
export type TaskCompleteInput = z.infer<typeof taskCompleteSchema>;

export type TaskListResponse = { items: TaskView[]; today: string };
