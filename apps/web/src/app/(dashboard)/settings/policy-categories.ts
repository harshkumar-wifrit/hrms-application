/**
 * Settings → Policies layout (frontend only). Each card names an existing policy type (the registry in
 * apps/api/src/lib/policy/types, string values copied here because the web app does not import the API) or one of the
 * fixed cards that link to existing screens. A card renders only when its data or screen exists; a policy type the
 * registry returns but this list does not name falls back to General policies, so nothing is hidden.
 */

export type PolicyCardConfig =
  | { kind: "policy"; type: string }
  | { kind: "approval-chain"; requestType: string }
  | { kind: "exit-rules" }
  | { kind: "policy-history" };

export type PolicyCategoryConfig = {
  id: string;
  label: string;
  cards: PolicyCardConfig[];
};

export const POLICY_CATEGORIES: PolicyCategoryConfig[] = [
  { id: "general", label: "General policies", cards: [{ kind: "policy", type: "employee_id_format" }] },
  {
    id: "employment",
    label: "Employment policies",
    cards: [
      { kind: "policy", type: "notice_period" },
      { kind: "policy", type: "probation_period" },
    ],
  },
  {
    id: "approvals",
    label: "Approval chains",
    cards: [
      { kind: "approval-chain", requestType: "profile_change" },
      { kind: "approval-chain", requestType: "resignation" },
    ],
  },
  { id: "resignation", label: "Resignation & exit", cards: [{ kind: "exit-rules" }] },
  { id: "management", label: "Policy management", cards: [{ kind: "policy-history" }] },
];

/** The category an unlisted policy type is shown under, so a newly registered type is never hidden. */
export const FALLBACK_CATEGORY_ID = "general";

/** Shown on a policy card that has no version in force and no upcoming one, where the defaults do not make it usable. */
export const NOT_CONFIGURED_HINTS: Record<string, string> = {
  notice_period: "Publish a notice-period policy to enable resignation submissions.",
  attendance_rules: "Publish a reviewed attendance rules policy before evaluating attendance days.",
  attendance_period: "Publish an attendance period policy before calculating period boundaries.",
  regularization: "Publish regularization rules before employees can submit requests.",
};

/** Request types the Approval chains cards name (the engine's internal identifiers; labels live in approvals/chain-format.ts). */
export const APPROVAL_CARD_REQUEST_TYPES = POLICY_CATEGORIES.flatMap((category) =>
  category.cards.flatMap((card) => (card.kind === "approval-chain" ? [card.requestType] : [])),
);

/** Attendance policies (spec 50) live under Attendance & Leave → Shifts & Policies in the sidebar, not on this page. */
export const MOVED_TO_SIDEBAR_POLICY_TYPES: readonly string[] = ["attendance_rules", "attendance_period", "regularization"];

/**
 * Lays the policy types the server returned, plus the fixed cards, into their categories. A category with no cards is
 * dropped; a type no category names goes to the fallback category (except the types that moved to the sidebar); a named
 * policy card whose type the server did not return is dropped (it has nothing to show).
 */
export function layoutPolicyCategories(policyTypes: readonly string[]): Array<{ category: PolicyCategoryConfig; cards: PolicyCardConfig[] }> {
  const available = new Set(policyTypes);
  const listed = new Set(POLICY_CATEGORIES.flatMap((category) => category.cards.flatMap((card) => (card.kind === "policy" ? [card.type] : []))));
  const unlisted = policyTypes.filter((type) => !listed.has(type) && !MOVED_TO_SIDEBAR_POLICY_TYPES.includes(type));

  return POLICY_CATEGORIES.map((category) => {
    const cards = category.cards.filter((card) => card.kind !== "policy" || available.has(card.type));
    if (category.id === FALLBACK_CATEGORY_ID) for (const type of unlisted) cards.push({ kind: "policy", type });
    return { category, cards };
  }).filter(({ cards }) => cards.length > 0);
}
