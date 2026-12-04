# Phase 2 Client Policy Requirements

Analysis document, 2026-12-02. Lists the documents, data and clarifications we need from the pilot customer (and from counsel and the owner) for Phase 2. For each one it gives why we need it, which settings it fills, which specs depend on it and when it is needed.

- **This extends the intake checklist** in [phase-2-policy-coverage.md §1](phase-2-policy-coverage.md#1-document-intake). D1–D10 keep their numbers from there. D11–D21 are added here because the specs need them too. Received documents are logged in coverage §1, and the rules taken from them are logged in coverage §3.
- **Questions for the client** are in [phase-2-client-questionnaire.md](phase-2-client-questionnaire.md). Its section letters (A–W) are cited below.
- **Handling rules (spec 44, PRD §17 "Test data"):**
  - Documents are kept **outside the repository**. Only the rules taken from them go into the coverage matrix, with no employee names or codes.
  - Values from the client are configured **in the client's tenant only**, never as built-in defaults (spec 44 §6).
  - Nothing in this file is a client value. As of 2026-12-02 **no pilot is named (D-2) and nothing has been received**.

## 1. Three kinds of input

| Kind | Examples | Needed before | Why then |
|---|---|---|---|
| **Policy rules** (documents) | Attendance, leave, holiday, notice, probation, regularization, approvals | **Building** the spec that implements them | A rule with no configuration slot changes the spec. That change must be made before the spec starts (spec 44 §5, R-03) |
| **Scope answers** (yes/no) | Biometric devices? SSO? Location at punch? | **Phase 2 planning** | They decide whether specs 73, 74 and 75 are built, and whether 52 is switched on |
| **Go-live data** | Roster, employee groups, joining and confirmation dates, opening balances, device user numbers | **Configuring the pilot tenant**, before the pilot month (spec 76) | Data is loaded through the built screens and imports. It does not change the specs |

## 2. Checklist

| # | Document / information | Mandatory? | Needed before | Provided by | Feeds specs | Questionnaire |
|---|---|---|---|---|---|---|
| — | **Pilot profile** (company, legal entities, branches and states, headcount, shifts in use, current tools) | **Mandatory** | Phase 2 start (D-2) | Owner + client HR | All | A |
| D1 | Attendance policy: shift times, grace, late and half-day rules, full-day hours, break rules, single-punch handling | **Mandatory** | Phase 2 start (specs 49–50 start in the first parallel track) | Client HR | 49, 50, 51, 53, 69 | B, E |
| D2 | Weekly offs per branch (and per category, if they differ) | **Mandatory** | Phase 2 start (spec 50) | Client HR | 50 (and 57/60 day counts) | C |
| D3 | Regularization rules and monthly cap | **Mandatory** | Spec 54 | Client HR | 54, 69 | G |
| D4 | Attendance cut-off and lock dates | **Mandatory** | Spec 50 (`attendance_period` is defined there) | Client HR + payroll | 50, 54, 56, 62 | H |
| D5 | Leave policy: types, eligibility, accrual, pro-rata, probation limits, carry-forward, expiry, encashment, notice, document rules, overdraft | **Mandatory** | Phase 2 start (it shapes the evaluator's leave fractions in 50; the build order puts 57 after 56) | Client HR | 50, 57, 58, 59, 60, 61, 62 | I–N |
| D6 | Holiday lists per location for the pilot year (mandatory, optional, floating), and how many optional days each person may pick | **Mandatory** | Spec 48 | Client HR | 48, 57, 60, 63 | D |
| D7 | Notice periods (by probation/confirmed, and by contract or category) | **Mandatory** | Spec 47 | Client HR | 47, 67 | P |
| D8 | Onboarding checklist (items, owner, due relative to joining) | **Mandatory** | Spec 46 | Client HR + IT + admin | 46 | Q |
| D9 | Who approves leave, leave cancellation, regularization, resignation, and in how long | **Mandatory** | Specs 47, 54, 60, 63 | Client HR | 39 chains, 47, 54, 60, 63 | R |
| D10 | Probation period (and how confirmation is done today) | **Mandatory** | Spec 46 | Client HR | 46, 47, 57, 59 | O |
| D11 | Organisation and locations: legal entities, branches with state, time zone and address (and map coordinates if location is used), which branch each team works from | **Mandatory** | Phase 2 start (48–50, 52, 56) | Client HR / admin | 48, 49, 50, 52, 56, 72 | A |
| D12 | Shift roster: who works which shift, rotation patterns, default shift per branch | **Mandatory** (data) | Configuring the pilot tenant (after 49) | Client HR / supervisors | 49 | B |
| D13 | Employee categories that are treated differently (e.g. field staff, factory staff, trainees) | **Mandatory if** any rule differs by category | Spec 50 (groups) | Client HR | 50, 54, 57, 61 | A, E |
| D14 | Employee go-live data: joining dates, probation/confirmation status, contract notice overrides, managers, and gender only where a leave type depends on it | **Mandatory** (data) | Configuring the pilot tenant | Client HR | 46, 47, 57, 59 | W |
| D15 | Opening leave balances per employee and type, as of the go-live date | **Mandatory** (data) | Before the pilot month (import built in 58) | Client HR / payroll | 58 | W |
| D16 | Location monitoring sign-off: purpose, notice text for employees, retention period (counsel-reviewed) | **Mandatory only if** location is used | Switching spec 52 on (not building it) | Client counsel + HR | 52 | F |
| D17 | Payroll handover: what the current payroll tool needs each month (columns, how loss of pay is counted) | **Mandatory** | Spec 62 | Client payroll | 62 | V |
| D18 | Policy documents to publish in the policy hub, and which need acknowledgement | Optional (recommended) | Spec 65 | Client HR | 65 | S |
| D19 | Biometric devices: make, model, firmware, push / gateway / file export, a sample export file, device user-number scheme | **Mandatory if** devices are used | Decision before Phase 2 planning (Q-1). Details before spec 73 | Client IT | 73, 74 | T |
| D20 | Identity provider (if SSO is wanted): provider name, OIDC or SAML, email domains, admin fallback accounts | **Mandatory if** SSO is wanted | Decision before Phase 2 planning. Details before spec 75 | Client IT | 75 | U |
| D21 | Pilot volumes (D-8) and pilot-month people: busiest punch minute, month-end concurrent users, ≥ 5 employees + 2 managers for usability sessions, UAT signatory | **Mandatory** | Spec 76 (volumes before Phase 2 release) | Client IT + HR | 51, 76 | A, W |

## 3. Document details

### Pilot profile (D-2)
- **Why:** PRD §18 makes Phase 2 depend on "real policy documents from the pilot customer". §20 D-2 must close "before Phase 2 design".
- **Fills:** `pilot.md` (segment, entities, branches and states, headcount, shifts in use, tools, contacts by role title).
- **Clarify:** headcount with contractors and notice-period staff counted separately (D-10). Payroll tool name. Whether devices or SSO are used (scope).

### D1 Attendance policy
- **Why:** ATT-002 is configuration "per employee group, branch or shift". The evaluator (50) is the single source of every day's status.
- **Fills:** P3.1–P3.14 (`attendance_rules`), SH4–SH14 (shift times, breaks, flexible windows, per-shift overrides).
- **Clarify:** is lateness counted from shift start or after grace (F-24)? What happens to a day where the person is late beyond the limit but works full hours (G-16)? Do they deduct for repeated lateness? That goes to an explicit decision, coverage §4. How are a single punch, unpaid breaks and rounding treated? Are there flexible shifts with core hours? Night shifts?

### D2 Weekly offs
- **Why:** PRD §13: weekly offs must be configurable per branch (state shops and establishments rules).
- **Fills:** P3.9–P3.10 per branch or group. Rotation `off` steps (SH18).
- **Clarify:** patterns such as alternate or 2nd/4th Saturdays. For rotating staff, do weekly offs come from the rotation or from the pattern (G-11)? What happens when a holiday falls on a weekly off (E-6, not built)?

### D3 Regularization
- **Why:** ATT-008 has a configurable monthly cap. W-2 is the dispute path for missing punches.
- **Fills:** P5.1–P5.5, the `regularization` chain (C5).
- **Clarify:** allowed kinds (missing in, missing out, wrong time, on duty). How far back. When evidence is needed. Whether anything beyond the cap is allowed.

### D4 Cut-off and lock
- **Why:** ATT-014 and the Phase 2 gate ("the attendance lock works"). Periods may not be calendar months.
- **Fills:** P4.1 `cycleStartDay` (1–28), P4.2 `lockAfterDays`.
- **Clarify:** cycle start day per legal entity. How many days after period end payroll needs locked data. Who locks. Whether the lock should be automatic (E-5, not built: today HR locks by hand).

### D5 Leave policy
- **Why:** LVE-001…003 are configuration. Balances must be trusted by employees and payroll.
- **Fills:** C3 (leave types), P6.1–P6.22 per type, P7 (conflict rule, if they have one).
- **Clarify:** each type's category, paid/unpaid, unit (day or hour). Eligibility (gender, tenure, probation). Notice, back-dating and maximum length. Documents. Overdraft and what happens when the balance is short. Accrual mode, amount and day. Pro-rata method for joiners (G-31). Leave year. Carry-forward cap, expiry, encashment. Whether a negative balance survives year-end (G-32). Whether sandwich leave applies (LVE-008, not built: exception). Statutory leave (maternity and similar) values, which are confirmed by counsel and never constants.

### D6 Holiday lists
- **Why:** LVE-007. PRD §13 holiday lists per branch.
- **Fills:** C1, C2 per branch and year, `optionalAllowance`, floating holiday type (C3, category `floating_holiday`).
- **Clarify:** optional holidays (how many, any approval? F-11 assumes none), floating holidays, half-day holidays (E-2, not modelled), substitute holidays.

### D7 Notice periods
- **Why:** ONB-006 calculates notice "from policy and contract".
- **Fills:** P2.1–P2.2 per scope, EMP1 per-employee override.
- **Clarify:** different notice by category or contract type (use group scope or the override, coverage §5b). Days or months. Whether working days are meant (F-9 counts calendar days). Buyout and waiver practice. Whether HR may retract an accepted resignation (owner decision G-37).

### D8 Onboarding checklist
- **Why:** ONB-002 [Config]. AU-07 creates the task bundle at joining confirmation.
- **Fills:** C4 templates (match by entity, department, designation or all; items, owner, due offset, reminder lead). T7 joining-form window.
- **Clarify:** do lists differ by department or designation? (The most specific match wins; lists are not merged, F-13.) Which documents are mandatory at joining (spec 36 document types)?

### D9 Approval matrix
- **Why:** every approval goes through the engine. Chains are configured per request type (spec 39).
- **Fills:** C5 chains and `slaHours` for `leave`, `leave_cancellation`, `regularization`, `resignation`. C6 delegation practice.
- **Clarify:** single or multi-step, by leave type or length? Escalation time. Who acts when the manager is away. Location-based steps are not supported (coverage §5b).

### D10 Probation
- **Why:** sets `probationEndDate` on day one (46). Probation also changes notice (47), leave eligibility (57) and accrual (59).
- **Fills:** P1.1, EMP2.
- **Clarify:** length (months only today, G-10). Does it differ by entity, branch or category? How confirmation happens today. The confirm/extend workflow is P2 and not built, so what does "confirmed" mean when the end date passes without a confirmation (G-08)?

### D11 Organisation and locations
- **Why:** calendars, weekly offs, time zones, geofences and locks are all per branch or entity.
- **Fills:** B1–B7, E1, branch state (G-27, no field yet).
- **Clarify:** any branch in another time zone? Branch coordinates (only if location is used).

### D12 Shift roster (data)
- **Why:** `scheduleFor` needs an assignment or a default.
- **Fills:** EMP3, EMP4, B7, SH16–SH19.
- **Clarify:** is there a default shift for everyone not on a roster (G-13)? How are swaps handled?

### D13 Employee categories
- **Why:** policy scope `group`. Only one group per employee per date (F-23).
- **Fills:** G1, G2.
- **Clarify:** if staff are split along two independent lines (e.g. "field" for attendance and "senior grade" for leave), that needs a workaround or a §5 exception (coverage §9a).

### D14 Employee go-live data and D15 opening balances
- **Why:** the pilot must run "without spreadsheets". Balances and dates must be right on day one.
- **Fills:** EMP1, EMP2, EMP5, G2, EMP3 through imports (spec 41 `leave_opening_balance`).
- **Clarify:** go-live date. Balance as-of date. Who signs off the reconciliation report. **Personal data stays out of the repository.**

### D16 Location monitoring sign-off
- **Why:** PRD §13 "Employee monitoring … needs legal review: purpose, proportionality, notice and retention agreed with counsel per customer". D-12. `locationCaptureEnabled` stays off until then.
- **Fills:** T9, T10, T11, B2–B5, P3.12. Coverage §6c.

### D17 Payroll handover
- **Why:** until Phase 3 the pilot's own payroll tool reads the locked inputs (spec 62 CSV).
- **Fills:** export columns check (no setting exists, G-49).
- **Clarify:** columns and format their tool imports. Whether loss of pay is counted in days the same way as F-22 (absent = 1, half-day absence = 0.5). How leavers in the month are handled (G-26).

### D18 Policy hub documents
- **Why:** DOC-005, NT-13 and the §21 acknowledgement metric.
- **Fills:** C7.
- **Clarify:** which documents need acknowledgement, and by when (G-36).

### D19 Biometric devices
- **Why:** Q-1 and R-07: file or gateway import first, then a short device list. Spec 16 rule: capture a real device payload before writing a parser.
- **Fills:** T12, T13, C10, EMP11. Decides whether 73–74 are built.

### D20 Identity provider
- **Why:** PLT-010 is optional and follows customer demand.
- **Fills:** T15–T20. Decides whether 75 is built.

### D21 Volumes and pilot-month people
- **Why:** D-8 replaces §14's assumptions in spec 76's performance run. §18 testing needs mobile usability sessions and §17 needs customer UAT.

## 4. Reviews by counsel or a domain expert

These are not client documents, but Phase 2 cannot release without them (coverage §6).

| Review | Who | Needed before | Covers |
|---|---|---|---|
| Labour-code defaults (§13 "in transition") | Counsel (A-5) | Each owning spec's release. Until then the product shows "placeholder until reviewed" | Defaults of `probation_period`, `notice_period`, `attendance_rules`, `attendance_period`, `regularization`, `leave_rules` (statutory leave in particular), joining-form days, the resignation chain |
| State shops and establishments per branch state | Counsel | Pilot configuration | Working hours, weekly offs, holiday lists per state (coverage §6b) |
| Employee monitoring | Client's counsel | Switching 52 on | D16 |
| Sandwich leave (only if the client has it) | Counsel, per jurisdiction | Before deciding the exception | LVE-008 (not built) |
| Evaluator, accrual, pro-rata, year-end and LOP case tables | **Domain expert** (named person) | Spec 76 (and the 50, 59, 62 case tables as they are written) | §17 release gate "domain verification" |

## 5. Owner decisions (Aditya), not client documents

Listed in full in [phase-2-gaps-and-decisions.md](phase-2-gaps-and-decisions.md). Those that need client input to decide: P2K-1 synthetic stand-in (only if no pilot), D-9 minimum group size, D-10 headcount definition, notification priorities (45), retracting an accepted resignation (47), optional-holiday approval (48), claw-back of yearly grants on exit (59), "away"-only visibility (61), announcement email (64), `report.scheduled` type (68), SSO MFA trust and group claims (75), and PR-2 / P2K-4 (protecting approved leave from policy changes).

## 6. Before Phase 2 starts, and what can come later

**Needed before Phase 2 implementation starts (P0):**
1. The **pilot profile** (D-2) and **organisation and locations** (D11).
2. The **scope answers**: devices yes/no (Q-1, D19 headline), SSO yes/no (D20 headline), location at punch wanted yes/no (D16 headline).
3. The **core rule documents** used by the first parallel tracks, which start right after spec 45: **D1** attendance policy, **D2** weekly offs, **D4** cut-off and lock, **D5** leave policy, **D6** holiday lists, **D7** notice periods, **D8** onboarding checklist, **D9** approval matrix, **D10** probation and confirmation practice, and **D13** categories (if any rule differs by category).

Spec 45 (notifications) needs none of these. It can start once Phase 1 is accepted, if the owner approves starting it before the intake closes (G-04).

**Can be collected later, before the specific feature:**

| Input | Latest point |
|---|---|
| D3 regularization rules | Before spec 54 |
| D16 location counsel sign-off (full text, retention) | Before switching 52 on for the pilot (52 can be built without it) |
| D17 payroll handover format | Before spec 62 |
| D18 policy hub documents | Before spec 65 (and before publishing in the pilot) |
| D-9, D-10 (owner) and report recipients | Before spec 67 / 68 |
| D19 device details and sample file | Before spec 73 (only if devices) |
| D20 identity provider details | Before spec 75 (only if SSO) |
| D12 roster, D14 employee data, D15 opening balances | Before configuring the pilot tenant for the pilot month (after 49, 46/47, 58 are built) |
| D21 volumes, usability participants, UAT signatory | Before spec 76 (volumes before Phase 2 release) |
| Notification preferences (quiet hours, digest time) | Any time. Defaults exist and the tenant can change them |
