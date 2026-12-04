# Phase 2 Dynamic Settings Inventory

Analysis document, 2026-12-02. Lists everything a company can configure in Phase 2 (specs 44–76), as the specs define it today. **No Phase 2 code exists yet**, so this describes what the specs say will exist. It does not describe built behaviour.

- **Sources:** specs `features/phase-2/44`–`76`, PRD §6.6, §6.7, §6.12, §13, §16, and the current `prisma/schema.prisma`, which is used for the "Exists today" column.
- **Related:** [phase-2-policy-coverage.md](phase-2-policy-coverage.md) §2 is the short mapping list used during intake, and §8 sorts behaviour into configurable, fixed safeguard, fixed rule and deferred. This file is the detailed version, one row per setting. [phase-2-client-questionnaire.md](phase-2-client-questionnaire.md) asks the client the questions that fill these settings in. [phase-2-gaps-and-decisions.md](phase-2-gaps-and-decisions.md) lists the gaps found here (G-numbers).
- **Rule (spec 44 §6):** every value is configured in each company's own tenant. No customer's value becomes a built-in default, a seed or a constant. When a spec gives a default, that default is a neutral placeholder. The product must label it "placeholder until reviewed" until counsel confirms it.
- **No settings were invented.** A key appears here only if a spec or the PRD names it. A value the spec leaves out is marked **not stated**. Ideas that go beyond the specs are listed in §11 and are **not approved**.

## Legend

| Column | Meaning |
|---|---|
| Eff-dated | The value applies from a date and earlier dates keep the earlier value (AC-03) |
| Versioned | A published value is never edited. A change publishes a new version (spec 33) |
| Edited by | The permission needed to change it. Default template holders are in `features/phase-2/README.md` → "Permissions added in Phase 2" |
| Exists today | **Yes**: in the schema or code now. **Partial**: a placeholder column or table exists. **No**: new |
| Scope precedence (policy types) | shift override (attendance only) > group > branch > entity > company (`none`). Spec 50 |

## Summary

| § | Section | Items |
|---|---|---|
| 1 | Tenant-level (company-wide) settings | 20 |
| 2 | Legal-entity settings | 1 (+ `attendance_period`, §7.4) |
| 3 | Branch settings | 7 |
| 4 | Employee-group settings | 2 |
| 5 | Shift settings (shift master, rotation, defaults) | 19 |
| 6 | Employee-specific overrides and per-user choices | 11 |
| 7 | Policy types: versioned, effective-dated, scoped company → entity → branch → group | 50 keys in 7 types |
| 8 | Configuration records (master data a company maintains) | 10 |
| | **Total configurable items** | **120** |
| 9 | Fixed system safeguards (not configurable) | references + 4 new |
| 10 | Fixed business rules (not configurable today) | F-1…F-23 + 11 new |
| 11 | Suggested enhancements (not approved) | 10 |

---

## 1. Tenant-level settings

These are ordinary tenant settings, not spec 33 policy types: one value per company, **not effective-dated, not versioned**, changes audited. The one exception is T11.

| ID | Setting | Description | Type / values | Default | Req. | Validation | Edited by | Spec | Exists today | New work |
|---|---|---|---|---|---|---|---|---|---|---|
| T1 | Tenant time zone | Zone for display, jobs and attendance dates of branches without their own zone | IANA zone | `Asia/Kolkata` | Yes | Valid IANA zone | `settings:manage` | 14, 49 | **Yes** | No. Note todos: a zone change leaves job schedules on the old zone |
| T2 | Quiet hours on/off | Whether non-urgent emails are held overnight | boolean | On (spec: "default 21:00–08:00, can be switched off") | Yes | — | `settings:manage` | 45 | No | Yes |
| T3 | Quiet hours window | Start and end of the quiet period, in tenant time | `HH:MM`–`HH:MM` | 21:00–08:00 | If T2 on | Valid times; window may cross midnight | `settings:manage` | 45 | No | Yes |
| T4 | Digest default for users | Whether new users get the daily digest of low-priority emails | boolean | Off | No | — | `settings:manage` | 45 | No | Yes |
| T5 | Digest send time | When the daily digest email goes out | `HH:MM` | 08:30 | If digest used | Valid time | `settings:manage` | 45 | No | Yes |
| T6 | Notification templates | In-app text, email subject and body per notification type | text with whitelisted variables | Built-in template | No | Unknown variable refused, named. No pay, bank or statutory variable | `settings:manage` | 30, 45 | **Partial**: override API exists, editor screen is new | Editor + preview |
| T7 | Joining form window | Days after joining that the joining form stays open | integer days | 30 (placeholder until reviewed) | Yes | ≥ 0 (not stated; G-21) | `settings:manage` (not stated; G-21) | 46 | No | Yes |
| T8 | Missing-punch notice time | Time next morning when NT-07 is sent | `HH:MM` | 10:00 | Yes | Valid time | `settings:manage` | 53 | No | Yes |
| T9 | Location capture | Master switch for capturing location at punch | boolean | **Off** | Yes | Turning on needs a reason confirming the legal review (D-12). Audited | `settings:manage` | 52 | No | Yes |
| T10 | Punch-location retention | Days punch coordinates are kept before deletion | integer days | 90 (placeholder until reviewed) | If T9 on | > 0 (not stated) | `settings:manage` | 52 | No | Yes |
| T11 | Location notice text | Plain-language notice employees acknowledge before the first capture | text | Not stated | If T9 on | — | HR (permission not stated; G-21) | 52 | No | Yes. **Versioned and audited**. The acknowledgement stores the version |
| T12 | Device expected reporting interval | How often a device should report. Past the threshold it is "offline" | duration | **Not stated** | If devices used | Not stated | Not stated | 74 (optional) | No | Yes, only if 74 is built |
| T13 | Device clock tolerance | How far a device clock may drift before punches are flagged `clock_drift` | duration | **Not stated** | If devices used | Not stated | Not stated | 73 (optional) | No | Yes, only if 73 is built |
| T14 | Maximum delegation length | Longest an approval delegation may run | integer days | 30 | Yes | PRD §7 rule 4 | `settings:manage` | 38 (used by 63) | **Yes** | No |
| T15 | SSO provider | OIDC: issuer, client id, client secret. SAML 2.0 only if required: metadata, signing certificate | structured. Secrets encrypted, never returned | None | If SSO | Issuer discovery succeeds | `settings:manage` | 75 (optional) | No | Only if 75 is built |
| T16 | SSO certificates (rotation) | A current and a next certificate, both accepted during rotation. Expiry is shown | certificates | — | SAML only | Valid and not expired | `settings:manage` | 75 | No | Only if 75 |
| T17 | SSO email domains | Email domains that send the login page to the provider | list of domains | — | If SSO | Domain format | `settings:manage` | 75 | No | Only if 75 |
| T18 | SSO required | Password login refused, except for the fallback list | boolean | Off (not stated; G-21) | No | — | `settings:manage` | 75 | No | Only if 75 |
| T19 | Password fallback list | Admin accounts that may still use a password when T18 is on | list of users | Empty | If T18 on | Active admins | `settings:manage` | 75 | No | Only if 75 |
| T20 | Provider enforces MFA | Trust the provider's MFA claim in place of our TOTP | boolean | Off | No | Takes effect only when the assertion also carries an MFA claim | `settings:manage` | 75 | No | Only if 75. *Confirm with Aditya* |

## 2. Legal-entity settings

| ID | Setting | Description | Type / values | Default | Req. | Eff-dated | Edited by | Spec | Exists today | New work |
|---|---|---|---|---|---|---|---|---|---|---|
| E1 | Fiscal year start month | Default leave-year start for `leave_rules` (P6.18). Also the reporting fiscal year (PRD §15) | 1–12 | 4 (April) | Yes | No | `org:manage` | 24, 57 | **Yes** | No |

The attendance period (cycle start day, lock-after days) is a policy type scoped to the entity. See §7.4.

## 3. Branch settings

Each value is one per branch, **not effective-dated** unless noted. Changes are audited.

| ID | Setting | Description | Type / values | Default | Req. | Validation | Edited by | Spec | Exists today | New work |
|---|---|---|---|---|---|---|---|---|---|---|
| B1 | Branch time zone | Zone for shift times and attendance dates at this branch | IANA zone, nullable | Tenant's zone (T1) | No | Valid IANA zone | `org:manage` (not stated) | 49 | No | Yes. Scoped extension of the "tenant zone" rule, to be logged in decisions |
| B2 | Latitude | Branch location for the geofence | decimal degrees | — | If geofence used | −90…90 | `org:manage` | 52 | No | Yes |
| B3 | Longitude | Branch location for the geofence | decimal degrees | — | If geofence used | −180…180 | `org:manage` | 52 | No | Yes |
| B4 | Geofence radius | Distance from the branch counted as "inside" | integer metres | 200 (placeholder, confirm in 44) | If geofence used | > 0 (not stated) | `org:manage` | 52 | No | Yes |
| B5 | Maximum location accuracy | A reading less accurate than this is flagged `location_imprecise` | integer metres | 100 | If geofence used | > 0 (not stated) | `org:manage` | 52 | No | Yes |
| B6 | Holiday calendar per year | Which calendar applies to the branch. Branches with none use the company default (C1) | reference | Company default | No | One calendar per branch per year | `holiday:manage` | 48 | No | Yes |
| B7 | Default shift | Shift for employees of the branch who have no assignment | reference to a shift | Company default shift (SH19) | No | Active shift | `shift:manage` | 49 | No | Yes |

The branch's **state** (which shops and establishments rules apply, PRD §13) is not a field. `Branch.address` is free text. See G-27.

## 4. Employee-group settings

Groups exist only to give policies a `group` scope (ATT-002 "per employee group"). One group per employee per date (F-23, coverage §9a).

| ID | Setting | Description | Type / values | Default | Req. | Eff-dated | Edited by | Spec | Exists today | New work |
|---|---|---|---|---|---|---|---|---|---|---|
| G1 | Employee group | `code`, `name`, `status` | record | — | No | No | `policy:configure` | 50 | **Partial**: `PolicyScopeType.group` exists, no table (todos) | Yes |
| G2 | Group membership | Employee → group from/to | effective-dated rows | — | No | **Yes**. No overlap per employee (database exclusion constraint) | `policy:configure` (bulk add by filter) | 50 | No | Yes |

## 5. Shift settings

**Effective-dated and versioned** (`ShiftVersion`): a published version is never edited, and the database refuses overlapping ranges. Edited with `shift:manage`, except assignment (`roster:assign`, §6). Spec 49. Today a placeholder `Shift` table exists (`graceMinutes` 15, `halfDayMinutes` 240, one "General" shift). Spec 49 migrates it; see G-12.

| ID | Setting | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| SH1 | Shift code | Identifier | text | — | Yes | Unique per tenant (implied) |
| SH2 | Shift name | Display name | text | — | Yes | — |
| SH3 | Kind | `fixed` · `rotating` · `flexible` | enum | — | Yes | — |
| SH4 | Start time | Wall-clock start in the branch's zone | `HH:MM` | — | Fixed shifts | — |
| SH5 | End time | Wall-clock end | `HH:MM` | — | Fixed shifts | — |
| SH6 | Crosses midnight | **Derived** (end ≤ start), not entered | boolean | — | — | — |
| SH7 | Scheduled break | Break deducted when `breakMode` = fixed | minutes | Not stated | No | ≥ 0 (implied) |
| SH8 | Required minutes | Flexible shifts: minutes to work inside the window | minutes | — | Flexible | > 0 (implied) |
| SH9 | Window start | Flexible shifts: earliest counted time | `HH:MM` | — | Flexible | — |
| SH10 | Window end | Flexible shifts: latest counted time | `HH:MM` | — | Flexible | — |
| SH11 | Core start | Flexible shifts: lateness is measured only against this, if set | `HH:MM` | None | No | Inside the window (implied) |
| SH12 | Override: grace minutes | Beats the `attendance_rules` value for this shift | minutes | None | No | ≥ 0 |
| SH13 | Override: half-day minutes | As above | minutes | None | No | ≥ 0 |
| SH14 | Override: full-day minutes | As above | minutes | None | No | ≥ 0 |
| SH15 | Version effective from | Date the version applies from | date | — | Yes | No overlap with another version |
| SH16 | Rotation pattern name | A repeating pattern | text | — | Rotating | — |
| SH17 | Rotation anchor date | Day 1 of the pattern | date | — | Rotating | — |
| SH18 | Rotation steps | Ordered `{ shift or off, days }` | list | — | Rotating | ≥ 1 step (implied) |
| SH19 | Company default shift | Used when an employee has no assignment and the branch has no default | reference | **Not stated** | Not stated | Not stated. See G-13 |

## 6. Employee-specific overrides and per-user choices

| ID | Setting | Description | Type / values | Eff-dated | Edited by | Spec | Exists today | New work |
|---|---|---|---|---|---|---|---|---|
| EMP1 | Notice period override (contract) | Wins over `notice_period`. Shown as the source of the proposed last day | number + `days`/`months` | No (current value). Audited | HR on the Job tab (`employee:write`, assumed) | 47 | No | Yes |
| EMP2 | Probation end date (typed) | HR may type it instead of using `probation_period`. A `confirmation` event clears it | date | No | HR | 46 | No (`probationEndDate` not in the schema) | Yes |
| EMP3 | Shift assignment | Employee → shift or rotation from/to | effective-dated | **Yes**. No overlap (exclusion constraint) | `roster:assign` | 49 | No | Yes |
| EMP4 | Roster override | One-day change: `{ date, shift or off, reason }`. Wins over the assignment | per date | Per date | `roster:assign` | 49 | No | Yes |
| EMP5 | Opening leave balance | Balance per leave type as of the go-live date | import `leave_opening_balance` | As-of date | `leave:adjust` (assumed; spec names the import only) | 58 | No | Yes |
| EMP6 | Manual leave adjustment | Credit or debit with a required reason | ledger entry | Effective date | `leave:adjust` | 58 | No | Yes |
| EMP7 | Optional holiday picks | Employee picks up to `optionalAllowance` optional days | per date | Before the date only | The employee (self) | 48 | No | Yes |
| EMP8 | Quiet hours override | Personal quiet window | `HH:MM`–`HH:MM` | No | The user | 45 | **Partial**: `quietFrom`/`quietTo` columns exist, nothing reads them | Yes |
| EMP9 | Digest switch | Receive low-priority emails as one daily digest | boolean | No | The user | 45 | No | Yes |
| EMP10 | Channel preferences per type | In-app/email on or off. Mandatory categories are locked | boolean per type | No | The user | 30 | **Yes** | No |
| EMP11 | Device user mapping | Device user number → employee, from/to | effective-dated | **Yes** | `device:map-users` | 74 (optional) | **Partial**: `DeviceUserMap` exists without dates | Only if 74 |

The employee's **group** (G2) and **branch, entity and department** (spec 35 employment history) also decide which policies apply. Those are placement, not overrides.

## 7. Policy types

All policy types follow spec 33: **versioned, effective-dated, never edited once published**, audited, previewed before publish. Recalculation uses the version valid on each date. Edited with `policy:configure`, except `leave_rules`, which uses `leave:policy` (spec 57's new optional `publishPermission`). **Exists today: No** for every type below. Only the spec 33 framework and `employee_id_format` exist. Every default the specs give is a **placeholder until counsel reviews it** (coverage §6a).

### 7.1 `probation_period`: spec 46

Scopes per spec: entity, branch, group. **The spec does not list `none` (company-wide). See G-09.**

| ID | Key | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| P1.1 | probation length | Sets `probationEndDate` on day one, unless HR typed one (EMP2) | integer **months** | Placeholder | Yes | Not stated. A unit in days is not offered (G-10) |

### 7.2 `notice_period`: spec 47

Scopes per spec: entity, branch, group (G-09 applies). The per-employee override is EMP1.

| ID | Key | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| P2.1 | notice on probation | Notice for an employee still on probation | number + `days` or `months` | Placeholder | Yes | Not stated |
| P2.2 | notice when confirmed | Notice for a confirmed employee | number + `days` or `months` | Placeholder | Yes | Not stated |

### 7.3 `attendance_rules`: spec 50 (ATT-002, ATT-006)

Scopes: none, entity, branch, group. Keys marked † can also be overridden per shift (SH12–SH14).

| ID | Key | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| P3.1 | `graceMinutes` † | A punch within this time after shift start is on time | minutes | Placeholder | Yes | ≥ 0 |
| P3.2 | `halfDayIfLateBeyondMinutes` | Arriving later than this (counted from shift start) makes the day a half day. Also the live board's "absent" cut-off (69) | minutes | Optional, unset | No | Not stated |
| P3.3 | `earlyExitGraceMinutes` | Leaving this long before shift end or less is not an early exit | minutes | Placeholder | Yes | ≥ 0 |
| P3.4 | `fullDayMinutes` † | Net worked minutes for a full day | minutes | Placeholder | Yes | Not stated (G-15: should it be ≥ half day?) |
| P3.5 | `halfDayMinutes` † | Net worked minutes for a half day. Below it the day is absent | minutes | Placeholder | Yes | Not stated |
| P3.6 | `rounding.mode` | How worked minutes are rounded | `none` · `nearest` · `floor` · `ceil` | Placeholder | Yes | — |
| P3.7 | `rounding.toMinutes` | Rounding step N | minutes | Placeholder | If mode ≠ none | > 0 |
| P3.8 | `breakMode` | `none` · `fixed` (deduct the shift's scheduled break) · `tracked` (break punches) | enum | Placeholder | Yes | Break punches refused unless `tracked` |
| P3.9 | `weeklyOffs.days` | Weekdays always off | set of weekdays | Placeholder | Yes | — |
| P3.10 | `weeklyOffs.nth` | "nth weekday of the month" offs, e.g. 2nd and 4th Saturday | list of (n, weekday) | None | No | n in 1–5 (implied) |
| P3.11 | `singlePunchHandling` | A day with one punch is `missing_punch` and counted absent until regularized, or counted as a half day | `missing_punch` · `half_day` | `missing_punch` (stated as "the default") | Yes | — |
| P3.12 | `geofence` | Whether location is checked at punch (only when T9 is on) | `off` · `flag` | `off` | Yes | — |
| P3.13 | `webPunch` | Whether employees may punch from the browser or phone | `on` · `off` | **Not stated** (G-21) | Yes | — |
| P3.14 | `maxOfflineHours` | Oldest offline punch accepted. Older ones go to regularization | hours | 48 | Yes | > 0 |

### 7.4 `attendance_period`: spec 50 (used by 54, 56, 62, reports)

Scopes: none, entity.

| ID | Key | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| P4.1 | `cycleStartDay` | Day of the month the attendance period starts | 1–28 | Placeholder | Yes | 1–28 (F-20) |
| P4.2 | `lockAfterDays` | Planned lock date = period end + N days. Drives NT-09 reminders. HR still locks by hand | integer days | Placeholder | Yes | ≥ 0 (implied) |

### 7.5 `regularization`: spec 54 (ATT-008)

Scopes: none, entity, branch, group.

| ID | Key | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| P5.1 | `monthlyCap` | Requests allowed per attendance period. Pending and approved both count | integer | Placeholder | Yes | ≥ 0 (implied) |
| P5.2 | `allowedKinds` | Which kinds of request may be made | subset of: missing in · missing out · wrong time · on duty outside the office ("list confirmed in 44") | Placeholder | Yes | ≥ 1 kind (implied) |
| P5.3 | `maxDaysBack` | How far back a day may be regularized | integer days | Placeholder | Yes | ≥ 0 |
| P5.4 | `evidenceRequiredFor` | Kinds that need an attached document | subset of allowed kinds | None | No | Subset of P5.2 (implied) |
| P5.5 | `advisoryThresholdPercent` | Requests ≥ this share of working days put the employee on the manager's **advisory** list (no penalty) | percent | 20 | Yes | 0–100 |

A reason is always required. That is fixed, not a setting.

### 7.6 `leave_rules`: spec 57 (LVE-001…003), used by 58–60

Scopes: none, entity, branch, group. **One rule block per leave type.** Published with `leave:policy`. Hour-unit types keep balances in hours, day types in steps of 0.5 (F-7).

| ID | Key (per leave type) | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| P6.1 | eligibility · gender | Who may take it | `any` or a list | Placeholder | Yes | Gender is never returned to a viewer without `employee:read-personal` |
| P6.2 | eligibility · minimum tenure | Days of service before the type can be used | integer days | Placeholder | No | ≥ 0 |
| P6.3 | eligibility · probation | During probation: `allowed` · `not allowed` · `capped at N days` | enum (+ N) | Placeholder | Yes | N ≥ 0 |
| P6.4 | application · half day allowed | Half-day sessions offered | boolean | Placeholder | Yes | — |
| P6.5 | application · minimum notice | Days before the start date the request must be made | integer days | Placeholder | No | ≥ 0 |
| P6.6 | application · maximum days back | How far back leave may be applied | integer days | Placeholder | No | ≥ 0 |
| P6.7 | application · maximum consecutive days | Longest single request | integer days | Placeholder | No | > 0 |
| P6.8 | application · document beyond N days | A request longer than N days needs a document of the named type | N + document type | None | No | Document type exists |
| P6.9 | balance · overdraft | Days the balance may go below zero | number | **0** | Yes | ≥ 0 |
| P6.10 | balance · excess handling | When balance is short: `block` or `convert_to_unpaid` (only after the employee confirms) | enum | Placeholder | Yes | — |
| P6.11 | accrual · mode | `none` · yearly grant at leave-year start · monthly accrual | enum | Placeholder | Yes | — |
| P6.12 | accrual · amount | Yearly grant, or X per month | number | Placeholder | If mode ≠ none | ≥ 0 |
| P6.13 | accrual · day of month | Day D on which the monthly accrual posts | 1–28/31 (not stated) | Placeholder | If monthly | Not stated |
| P6.14 | pro-rata · method | For joiners: by days, or by months with a joining-day cut-off | `days` · `months` | Placeholder | Yes | — (the "by days" formula is not stated: G-31) |
| P6.15 | pro-rata · cut-off day | Months method: joining after this day excludes the joining month | day of month | Placeholder | If months | Boundary not stated (G-31) |
| P6.16 | pro-rata · rounding | `none` · nearest 0.5 · down to 0.5 · up to 0.5 | enum | Placeholder | Yes | — |
| P6.17 | probation behaviour | Accrue but not usable until confirmation, or no accrual until confirmation | enum | Placeholder | Yes | Depends on what "confirmed" means (G-08) |
| P6.18 | leave-year start month | Start of the leave year | 1–12 | The entity's fiscal year start (E1) | Yes | Scoped below the entity, this conflicts with the per-entity year-end (G-30) |
| P6.19 | carry-forward cap | Most days carried into the next year | number | Placeholder | Yes | ≥ 0 (test: a negative value → 400 naming `config.<type>.carryForwardCap`) |
| P6.20 | carry-forward expiry | Carried days expire after N months | integer months | None | No | ≥ 0 |
| P6.21 | excess at year-end | Days above the cap: `lapse` or `encashable` | enum | Placeholder | Yes | — |
| P6.22 | encashable up to | Most days recorded as `encashment_due` (paid in Phase 3) | number | Placeholder | If encashable | ≥ 0 |

**Referenced but not defined:** spec 59's NT-11 uses "the policy's window" (expiring soon) and "the policy's threshold" (balance low), but spec 57 defines neither key. See **G-29**.

### 7.7 `leave_conflict`: spec 61 (LVE-006)

Scopes: none, entity, branch, group.

| ID | Key | Description | Type / values | Default | Req. | Validation |
|---|---|---|---|---|---|---|
| P7.1 | team basis | Who counts as "the team" | same primary manager · same department | Same primary manager | Yes | — |
| P7.2 | threshold percent | Warn when the share away would exceed this | percent | 30 | Yes | 0–100 |
| P7.3 | minimum team size | The rule applies only to teams at least this large | integer | 4 | Yes | ≥ 1 |
| P7.4 | count pending leave | Whether pending requests count as away | boolean | Yes | Yes | — |

## 8. Configuration records (master data)

Records a company creates and maintains. They are not single values, but they drive behaviour just as much.

| ID | Record | Key fields | Versioned / eff-dated | Edited by | Spec | Exists today |
|---|---|---|---|---|---|---|
| C1 | Holiday calendar | name, year, `optionalAllowance`, draft/published, company-default flag, branch assignment | Per year. Dates inside a locked period cannot change | `holiday:manage` | 48 | No |
| C2 | Holiday | date, name, kind `mandatory` · `optional`, note | Inside the calendar | `holiday:manage` (CSV import, copy from last year) | 48 | No |
| C3 | Leave type | code, name, category (fixed list, F-8), paid, unit `day` · `hour`, status | Deactivated, never deleted | `leave:policy` | 57 | **Partial**: `LeaveRequest.leaveType` is a free string, no table |
| C4 | Onboarding template | name, match (`entity` · `department` · `designation` · `all`), items {title, description, owner (manager · role · named user · joiner), due offset days, reminder lead time} | **Versioned** (spec 33 way). Bundles keep their items | `onboarding:configure` | 46 | No |
| C5 | Approval chains for `leave`, `leave_cancellation`, `regularization`, `resignation` | steps, approver rule, `slaHours` per step | **Versioned** (spec 39), copied into each request | Chain configuration permission (spec 39) | 47, 54, 60, 63 | **Mechanism yes**. These four request types are new |
| C6 | Delegations | delegator, delegate, dates | Date range | The user or HR (spec 38) | 38, 63 | **Yes**. Spec 63 adds substitute suggestions |
| C7 | Policy hub document version | file or text, effective from, `requiresAck`, `ackDueDays`, audience | **Versioned**, never edited | `policy_hub:manage` | 65 | No |
| C8 | Announcement | title, body, audience, publish/expiry, pinned | Edits after publish keep the reads and show "edited" | `announcement:manage` | 64 | No |
| C9 | Report saved views and schedules | filters, sharing with a role, schedule (daily/weekly/monthly, hour, recipients) | — | `report:view` (self) / `report:schedule` (others) | 67, 68 | No |
| C10 | Device file-import column mapping | column → field per device model | — | `device:map-users` | 73 (optional) | No |

## 9. Fixed system safeguards (not configurable)

The authoritative list is [phase-2-policy-coverage.md §8b](phase-2-policy-coverage.md#8b-fixed-system-safeguards-not-configurable-by-design): tenant isolation, never-edited published versions, append-only punch/audit/ledger/snapshots, the ledger-sum balance, lock immutability, no penalty from a flag, no self-approval, required reasons, pinned HR corrections, unverified bank details kept from payroll, gender and medical protection, no overtime or comp-off accrual, year-end equal to the simulation, deactivate-not-delete, location off by default, and a pure evaluator.

This analysis found four more safeguards in the specs. Coverage §8b does not list them:

| Safeguard | Spec |
|---|---|
| Punch time is the **server's** time for web and mobile. The device clock is never trusted (offline punches keep their claimed time but are flagged) | 51 (ATT-001) |
| The employee always comes from the session, never from the request body (punch, ESS home) | 51, 66 |
| Location is captured once, at the moment of the punch. Never in the background | 52 (§6.6) |
| Scheduled reports carry a sign-in link only, never data or attachments, and run under the recipient's own scope | 68 (§15 rule 1) |

## 10. Fixed business rules (not configurable today)

The authoritative list is [phase-2-policy-coverage.md §8c](phase-2-policy-coverage.md#8c-fixed-business-behaviours-that-may-need-review) F-1…F-23. Rules found in this analysis that §8c does not list:

| # | Fixed rule | Spec | Why it may matter to a client |
|---|---|---|---|
| F-24 | `lateMinutes` is counted from **shift start**, not from the end of grace (09:42 on a 09:30 shift with 10 min grace = 12 min late) | 50 | Some policies count lateness after grace |
| F-25 | Live-board "absent" cut-off falls back to the **shift midpoint** when `halfDayIfLateBeyondMinutes` is unset | 69 | Defined only in 69, not in the evaluator |
| F-26 | A punch whose claimed time is > 60 s old is treated as an offline punch. A claimed time later than receipt is stored at server time and flagged `clock_drift` | 51 | — |
| F-27 | Geofence: inside when distance − accuracy ≤ radius. One fence per branch | 52 | Staff at client sites or multiple sites (ATT-010, P2) |
| F-28 | Policy acknowledgement reminders at **3 and 7 days**. "Remind now" at most once a day | 65 (NT-13) | `ackDueDays` exists but does not drive the reminders (G-36) |
| F-29 | The team-conflict check only warns. It never blocks | 61 (LVE-006) | — |
| F-30 | Exports over 1,000 rows run as a job delivered by link | 67 | — |
| F-31 | A bulk employment change can be reversed within **24 hours**. A future-dated batch can be cancelled before it applies | 72 | — |
| F-32 | A cancelled joining closes the employee with an exit event "did not join". Records are never deleted | 46 | — |
| F-33 | Employees see colleagues' leave only as "away" (*confirm with Aditya*) | 61 | — |
| F-34 | Announcements are in-app only (*confirm with Aditya*) | 64 | — |

## 11. Suggested enhancements (not approved, not in Phase 2 scope)

Recorded so the client conversation can pick them up. **None is approved.** Each would need the owner's approval and its owning spec edited first (spec 44 §5). The existing proposals PR-1…PR-4 are in coverage §10.

| # | Suggestion | Would touch | Trigger |
|---|---|---|---|
| E-1 | A structured **state** field on the branch (PRD §13 shops and establishments are per state) | 24, 48–50 | G-27 |
| E-2 | Half-day holidays (a holiday for one session) | 48, 50, 60 | If the client's holiday list has them |
| E-3 | Configurable duplicate-punch merge window (F-2) and punch window (F-3) | 50, 53 | Long or split shifts |
| E-4 | Employment type (employee / contractor) so D-10 can label contractors | 34, 67 | D-10 |
| E-5 | Automatic lock on the planned lock date (today HR locks by hand) | 56 | If the client expects it |
| E-6 | Substitute holiday when a holiday falls on a weekly off | 48, 50 | If the client's policy has one |
| E-7 | Quarter-day or hour-based sessions for day-unit leave (F-7) | 57, 60 | If the client's policy has them |
| E-8 | Notice in working days, and last-day adjustment off a non-working day (F-9) | 47 | If contracts say so |
| E-9 | Minimum group size for aggregate reports as a tenant setting (D-9 "5, configurable") | 67–68 | D-9 (spec 67 defers it to Phase 3) |
| E-10 | Several geofences per branch, or client-site fences | 52 | Staff at client sites |
