# Phase 2 Kickoff — Pilot Policy Intake and Open Decisions

## Overview

PRD §18 makes Phase 2 depend on "Phase 1; **real policy documents from the pilot customer**", and §20 lists decisions that must be closed *before Phase 2 design* (D-2, D-12), *before Phase 2 reports* (D-9, D-10) and *before Phase 2 release* (D-8). Risk R-03 ("customer policies vary more than the policy engine supports") is mitigated by "collect real policies from the pilot early, **extend the engine by configuration before code**, keep an exceptions list". This spec writes no product code. It gathers those inputs, maps every pilot rule onto the configuration that specs 45–76 define, and records the decisions, so Phase 2 is built against real policy instead of guesses. Specs 45–76 were drafted before the pilot's documents existed; this spec is where they are corrected.

**Implements:** PRD §18 Phase 2 dependencies, §20 D-2, D-8 (pilot volumes), D-9, D-10, D-12, Q-1, Q-2, R-03 mitigation, §13 legal classification rows ("India's labour codes", "State shops and establishments rules", "Employee monitoring"), §12 "optional ones follow customer demand" (devices, SSO).
**Depends on:** 42 (Phase 1 gate green)

## Requirements

### 1. Pilot named (D-2)

- Record the pilot customer in `context/pilot.md`: segment (§3; the PRD recommends a 100–300 employee company with two branches), legal entities, branches and their states, headcount, shifts in use, current tools (spreadsheet, biometric export, payroll tool), contacts and review dates. **No personal data of the customer's employees** goes into the repo (§17 "Test data").

### 2. Policy intake and coverage matrix

- Collect the pilot's real documents: attendance policy (shift times, grace, late and half-day rules, weekly offs per branch, break rules, regularization rules and monthly cap, cut-off and lock dates), leave policy (types, eligibility, accrual, pro-rata, probation limits, carry-forward, expiry, encashment, notice, document rules), holiday lists per location (optional and floating), notice periods (by stage and by contract), the onboarding checklist, and who approves leave, regularization and resignation.
- Write `context/phase-2-policy-coverage.md`: **one row per pilot rule** → the configuration that expresses it (spec number, policy type, key and value), or **"exception"** with a proposal. Every exception is resolved before the spec that owns it starts — by extending configuration in that spec (preferred, OBJ-2) or by a deviation signed off by Aditya and logged in `decisions-made.md`. Nothing is hardcoded for the pilot (PRD principle 1).
- Rules that read like automatic penalties (for example "three late marks make a half-day deduction") are listed separately for an explicit decision. A written company rule applied as configuration is not an algorithmic flag, but PRD principle 2 and §1 ("treat every algorithmic flag as a warning … never an automatic penalty") mean it is decided, never assumed. Phase 2 specs build no such rule unless this decision says so.

### 3. Decisions recorded (`decisions-made.md`, section "Phase 2 kickoff")

- **D-12 employee monitoring:** the PRD recommends "offer as configurable, with legal review per customer". Phase 2 builds location capture at the moment of punch only (ATT-004, spec 52, off by default); selfie capture (ATT-005, P2) is not built. Record the pilot's legal review outcome and the agreed notice text and retention before spec 52 is switched on for them.
- **Q-1 attendance devices:** make, model, firmware, and whether they push (ADMS), sit behind a gateway, or only export files. Decides whether 73–74 are built in Phase 2 and which adapter comes first (R-07: file or gateway import first, a short device list).
- **SSO demand:** whether the pilot needs login through its identity provider (§12: optional, Phase 2, follows customer demand). Decides whether 75 is built.
- **Q-2 personas:** five to eight customer interviews done or booked before Phase 2 screens are frozen (§3). A finding that changes a screen is written into the matching spec before that spec starts.
- **D-9** (minimum group size; recommended 5, configurable) and **D-10** (headcount definition; recommended "report both with a clear label") — needed before 67–68.
- **D-8** performance and scale: the pilot's real volumes (employees, punches in the busiest minute of a shift start, concurrent users at month-end) replace §14's assumptions for spec 76's performance run.

### 4. Legal and compliance review list (§13)

- **Labour codes in transition:** "review wage definition, notice, working hours and leave provisions before finalizing payroll and attendance defaults". List every default Phase 2 seeds (attendance rules 50, regularization 54, leave rules 57, notice period 47, probation period 46) for counsel; each default's description says "placeholder until reviewed" until it is.
- **State shops and establishments:** confirm that per-branch configuration of working hours, weekly offs and holiday lists (48–50) covers every state the pilot operates in.
- **Employee monitoring (location):** purpose, notice text and retention (the §11 assumption is 90 days) agreed for the pilot.
- **Sandwich leave** (LVE-008, P2) is not built. If the pilot's policy has it, it goes on the exceptions list with "legal review per jurisdiction" (PRD wording).
- **Statutory leave** (maternity and similar): entitlements are configuration with counsel-confirmed defaults, never constants.

### 5. Specs adjusted

- Each Phase 2 spec the intake changes is edited **before it is started** (scope, defaults, tests), and `phase-2/README.md`'s order and "Depends on" lines are updated if needed.
- `prd-traceability.md`: every Phase 2 ID gets its "planned NN" spec in the same commit.

### 6. Policy independence (clarification, 2026-12-02)

Every company configures its own attendance, leave, shift, holiday and related policies. The pilot is the first company whose rules are mapped, not the template for the others (PRD principle 1, OBJ-2).

- **Pilot values belong to the pilot's tenant only.** The values extracted from the pilot's documents are entered as that tenant's own policy versions (spec 33) and holiday calendars, shifts and templates. They are never written into code, a migration, a seed, a role template or a built-in default.
- **Built-in defaults are not copied from any customer's policies.** A default that Phase 2 seeds (the §4 list) is a neutral placeholder that says "placeholder until reviewed" until counsel confirms it. Where a spec says a default is "a placeholder pending the 44 intake" (46, 50, 54, 57), it means pending the §4 counsel review, not "replaced by the pilot's value".
- **Company policies stay independent.** One tenant's policy change, version, calendar or exception never alters another tenant's. The intake maps the pilot's rules onto configuration that every tenant has; an exception resolved by extending configuration (§2) adds a setting available to all tenants, with a neutral default, never a pilot-shaped one.
- **Versioning and effective dates are preserved.** Pilot policies follow spec 33's rules like any other: published versions are never edited, a change publishes a new version from a date, and recalculation uses the version valid on each date (AC-03, PLT-007). This clarification changes no part of that model.

The policy coverage matrix (`context/phase-2-policy-coverage.md` §8–§10) separates company-configurable policy from fixed safeguards, fixed business behaviours that may need review and deferred functionality, and records the proposals that are **not** part of approved Phase 2 scope.

## Notes

- Specs 39–43 can finish while this runs; building 45+ starts only once 42 is green.
- If no pilot is signed when Phase 2 must start, record the stand-in (a synthetic two-branch company built from the PRD's §3 segment) as a deviation; the Phase 2 gate (76) still needs a real pilot month.

## Testing

1. The coverage matrix has a row for every rule in the pilot's documents; no row is "unmapped"
2. Every exception has a resolution: a named configuration extension in a named spec, or a signed-off deviation
3. `decisions-made.md` has dated entries for D-2, D-8 (volumes), D-9, D-10, D-12, Q-1, Q-2 and SSO demand
4. `prd-traceability.md` gives every Phase 2 ID a planned spec
5. No personal data of the pilot's employees in any committed file (grep the employee names and codes from the documents received)
6. No pilot-specific value appears in code, a migration, a seed or a built-in default: every mapped row in the coverage matrix (§3) is configured in the pilot's tenant only (§6)
