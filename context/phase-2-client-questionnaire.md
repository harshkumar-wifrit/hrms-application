# HRMS Setup Questionnaire: Attendance, Leave and Self-Service

**For:** the HR team of our pilot company (shared through Aditya).
**Purpose:** we are configuring attendance, leave, holidays, shifts, onboarding and resignation for your company. Every answer becomes **your company's own setting**, which you can change later. Nothing here is fixed for you.

**How to answer**
- Answer in your own words. "We don't have this rule" is a perfectly good answer.
- If you already have a written policy (attendance policy, leave policy, holiday list, joining checklist), **attach it**. You can then answer a question with "see policy, section 3".
- If different branches or staff groups follow different rules, tell us each one.
- Sections T and U only apply if you use biometric devices or want company single sign-on.
- Please do **not** send employee personal details in this form. We will ask for employee data separately, in a secure way, at go-live.

> **For the HRMS team (not for the client):** the last column maps each answer to the setting or rule it decides. IDs refer to [phase-2-settings-inventory.md](phase-2-settings-inventory.md) (T/E/B/G/SH/EMP/P/C), fixed rules F-n, gaps G-n in [phase-2-gaps-and-decisions.md](phase-2-gaps-and-decisions.md), and documents D-n in [phase-2-client-policy-requirements.md](phase-2-client-policy-requirements.md). Remove this column before sending if you prefer. Answers are logged as rules in [phase-2-policy-coverage.md §3](phase-2-policy-coverage.md#3-pilot-rules) and never committed with personal data.

---

## A. Your company and locations

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| A1 | What are your company's legal entities (registered companies), and which offices or branches belong to each? | | D11 · legal entities, branches |
| A2 | For each branch: city and state? | | D11 · G-27 (branch state), coverage §6b |
| A3 | Is any branch in a different time zone from head office? Which? | | B1 |
| A4 | Roughly how many people work at each branch? Please count separately: permanent employees, contractors, and people serving notice. | | Pilot profile · D-10 |
| A5 | In which month does each company's financial year start? | | E1 (default leave year) |
| A6 | Do some groups of staff follow different attendance or leave rules (for example field staff, factory staff, trainees, senior management)? Please name each group and say what is different. | | G1, G2 (policy scope "group") |
| A7 | Can one person belong to two such groups at the same time (for example "field staff" and "senior grade")? | | F-23 · coverage §9a |
| A8 | Which tools do you use today for attendance, leave and payroll (spreadsheet, biometric software, app, payroll software)? | | Pilot profile |

## B. Working hours and shifts

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| B1 | Please list every shift: name, start time, end time, and unpaid break length. (You can fill in the shift table below.) | | SH1–SH5, SH7 |
| B2 | Does any shift end after midnight (a night shift)? | | SH6 · F-4 (hours belong to the start date) |
| B3 | Do any staff rotate between shifts? Describe the pattern (for example "5 days morning, 5 days night") and the date it started. | | SH16–SH18 |
| B4 | Do any staff work flexible hours? If yes: hours required per day, earliest start, latest finish, and any "must be in by" time. | | SH8–SH11 |
| B5 | For staff not on a roster, what is the normal shift at each branch? | | B7, SH19 · G-13 |
| B6 | Do any shifts have their own rules for grace time or half-day/full-day hours, different from the general rule? | | SH12–SH14 |
| B7 | How are shift swaps agreed today, and who agrees them? | | EMP4 (roster override) |

**Shift table (optional)**

| Shift name | Start | End | Unpaid break (min) | Which branches / groups | Rotating or flexible? |
|---|---|---|---|---|---|
| | | | | | |

## C. Weekly offs

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| C1 | What are the weekly off days at each branch? (For example "Sunday", or "Sunday plus 2nd and 4th Saturday".) | | P3.9, P3.10 (per branch) |
| C2 | Do any staff groups have different weekly offs? | | P3.9 at group scope |
| C3 | For staff on rotating shifts, are their off days part of the rotation itself? | | SH18 · G-11 |
| C4 | If a holiday falls on a weekly off, do you give another day off instead? | | E-6 (not built today) |

## D. Holidays

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| D1 | Please share the holiday list for each branch for this year (date and name). | | C1, C2 |
| D2 | Do you have optional (restricted) holidays? Which ones, and how many may each person choose in a year? | | C2 kind optional · `optionalAllowance` |
| D3 | Does choosing an optional holiday need a manager's approval? | | F-11 (today: no approval) |
| D4 | Do you have floating holidays (any day of the person's choice)? How many per year? Can unused ones be carried over? | | C3 category `floating_holiday` |
| D5 | Do you have any half-day holidays? | | E-2 (not modelled today) |
| D6 | Can a person cancel an optional holiday they chose? Until when? | | F-12 (today: before the date) |

## E. Marking attendance (late, half day, absent)

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| E1 | How many minutes after the shift starts can someone arrive and still be "on time"? | | P3.1 `graceMinutes` |
| E2 | When someone is late, do you count the minutes late from the shift start or from the end of the grace time? | | F-24 (today: from shift start) |
| E3 | If someone arrives very late, does the day become a half day? After how many minutes? | | P3.2 `halfDayIfLateBeyondMinutes` |
| E4 | If someone arrives very late but still works their full hours, what is the day: full day, half day, or late? | | G-16 |
| E5 | How many hours of work make a full day? A half day? Is less than a half day counted as absent? | | P3.4, P3.5 |
| E6 | If someone leaves early, how many minutes early is acceptable? What happens beyond that? | | P3.3 `earlyExitGraceMinutes` |
| E7 | Do you round worked time (for example to the nearest 15 minutes)? How? | | P3.6, P3.7 |
| E8 | Breaks: are they not tracked, a fixed deduction (e.g. 30 minutes), or do employees punch out and in for breaks? | | P3.8 `breakMode` |
| E9 | If someone punches only once in a day (forgot to punch out), is the day absent until corrected, or counted as a half day? | | P3.11 |
| E10 | Do repeated late arrivals lead to a deduction (for example "3 late marks = half day")? If yes, please share the exact written rule. | | Coverage §4: needs an explicit owner decision. Not built by default |
| E11 | Today, does working on a holiday or weekly off earn extra pay or a compensatory day off? (We only record it in this phase.) | | P2K-8: overtime and comp-off not in Phase 2 |

## F. How people punch, and location

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| F1 | How do employees mark attendance today: biometric device, mobile app, web, paper register? | | Scope (51, 73) |
| F2 | Should employees be able to punch in from their phone or browser? Everyone, or only some groups? | | P3.13 `webPunch` |
| F3 | Do you want the system to check that people are at the office when they punch from a phone? (Their location is taken only at the moment of punching.) | | T9, P3.12 · D-12 |
| F4 | If yes: why do you need it? Has your legal advisor reviewed it? What notice should employees see? How long should location be kept (we suggest 90 days)? | | T10, T11 · D16 |
| F5 | For each branch, how far from the office still counts as "at the office" (for example 200 metres)? | | B4 |
| F6 | Do some staff regularly work at client sites or more than one office? | | F-27, E-10 |
| F7 | If someone punches without internet and their phone reconnects later, how old may that punch be (in hours) and still be accepted? | | P3.14 `maxOfflineHours` |

## G. Attendance corrections (regularization)

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| G1 | Which corrections can employees ask for: missing punch-in, missing punch-out, wrong time, on official duty outside the office? Any others? | | P5.2 · G-22 |
| G2 | How many correction requests may a person make per month? | | P5.1 `monthlyCap` |
| G3 | How many days back can a correction be requested? | | P5.3 `maxDaysBack` |
| G4 | Which kinds of correction need proof attached? | | P5.4 |
| G5 | Who approves corrections? | | C5 chain `regularization` |
| G6 | Should a manager see a gentle note when someone asks for corrections often? From what share of working days (for example 20 %)? (This never affects pay.) | | P5.5 `advisoryThresholdPercent` |

## H. Attendance month and lock

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| H1 | On which day does your attendance month start for each company (the 1st, the 26th…)? | | P4.1 `cycleStartDay` (1–28) |
| H2 | How many days after the month ends must attendance be final for payroll? | | P4.2 `lockAfterDays` |
| H3 | Who closes ("locks") the attendance month? Should it happen automatically on a date, or by hand? | | G-23 · E-5 (today: by hand, HR Admin) |
| H4 | After the month is closed, who may still change attendance, and how should payroll receive the change (next month's adjustment)? | | Spec 56 override → queued adjustment (AC-10) |

## I. Leave types

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| I1 | Please list all your leave types. For each: paid or unpaid, and counted in days or in hours. | | C3 |
| I2 | Do you have short leave or "permission" by the hour? What is the limit? | | C3 unit hour · G-33 |
| I3 | Which statutory leaves do you provide (maternity, paternity, others), and with what entitlement? Has your legal advisor confirmed these? | | P6.* for statutory types · counsel review |

## J. Who can take each leave

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| J1 | Is any leave type only for women or only for men? | | P6.1 |
| J2 | Does any leave type need a minimum length of service first? How long? | | P6.2 |
| J3 | During probation, may each leave type be used: yes, no, or only up to a number of days? | | P6.3 |

## K. Applying for leave

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| K1 | For each leave type, may it be taken as a half day? | | P6.4 |
| K2 | How many days in advance must each type be applied for? | | P6.5 |
| K3 | How many days after the fact may each type be applied for? | | P6.6 |
| K4 | What is the most days in a row that can be taken at once, per type? | | P6.7 |
| K5 | When is proof needed (for example a medical certificate for sick leave longer than 2 days)? | | P6.8 |
| K6 | If someone does not have enough balance: should the request be refused, or should the extra days become unpaid leave (with the employee's agreement)? | | P6.10 |
| K7 | May anyone's balance go below zero? By how many days, and for which types? | | P6.9 overdraft |
| K8 | If someone takes leave on Friday and Monday, do Saturday and Sunday in between count as leave ("sandwich" rule)? | | LVE-008: not built. Exception plus legal review |
| K9 | Once approved leave has started, who must agree before it can be cancelled? | | Spec 60 (today: the original approver) |

## L. Earning leave (accrual)

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| L1 | For each type: is the full year's leave given at the start of the year, or earned month by month? How much, and on which day of the month? | | P6.11–P6.13 |
| L2 | Someone joins mid-year: how much leave do they get? Proportional by days or by months? If by months, does joining after a certain date skip that month? How is it rounded? A worked example would help. | | P6.14–P6.16 · G-31 |
| L3 | If leave is earned monthly and someone joins mid-month, do they earn the full first month, part of it, or nothing? | | G-31 |
| L4 | During probation: do people earn leave but cannot use it until confirmed, or earn nothing until confirmed? | | P6.17 · G-08 |
| L5 | Does your leave year follow the financial year or the calendar year? Is it the same for all staff? | | P6.18 · G-30 |
| L6 | When someone leaves mid-year, is leave already given for the year reduced? | | G-34 (today: not reduced before Phase 3) |
| L7 | Should employees be warned when their balance is low or about to expire? At what level, and how far ahead? | | G-29 (no setting yet) |

## M. Year end: carry-forward, expiry and encashment

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| M1 | For each type, how many unused days can be carried into the next year? | | P6.19 |
| M2 | Do carried-over days expire? After how many months? | | P6.20 |
| M3 | Days above the carry-forward limit: lost, or paid out (encashed)? Up to how many days? | | P6.21, P6.22 (payment happens in Phase 3) |
| M4 | If someone ends the year with a negative balance, what happens? | | G-32 |
| M5 | Who checks the year-end results before they are applied? | | Spec 59 simulation (`leave:policy`) |

**Leave rules table (optional: one row per leave type; answers sections I–M together)**

| Leave type | Paid? | Days/hours | Only for | Min. service | In probation | Half day? | Advance notice | Max days back | Max in a row | Proof after N days | If short: refuse / unpaid | May go negative by | Given yearly or monthly (amount, day) | Joiners: by days / months, cut-off, rounding | Probation: earn & hold / earn nothing | Carry-forward max | Expires after (months) | Above limit: lost / paid (max) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| | | | | | | | | | | | | | | | | | | |

## N. Team leave

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| N1 | Should managers be warned when too many of a team would be away at once? Above what share (for example 30 %)? (It warns; it never blocks.) | | P7.2 |
| N2 | Is "the team" everyone with the same manager, or the whole department? | | P7.1 |
| N3 | Below what team size should the warning not apply? | | P7.3 |
| N4 | Should leave that is still waiting for approval count as "away"? | | P7.4 |
| N5 | Should colleagues see who is on leave? If yes, only as "away" (no leave type or reason)? | | F-33 · G-37 |

## O. Probation and confirmation

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| O1 | How long is probation? Is it different for any company, branch or staff group? | | P1.1 |
| O2 | Is probation ever set in days rather than months? | | G-10 |
| O3 | How is someone confirmed today: automatically at the end of probation, or by a letter or decision? | | G-08 |
| O4 | If probation ends and no decision has been made, is the person treated as confirmed? | | G-08 (affects notice, leave eligibility and accrual) |

## P. Notice period and resignation

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| P1 | What is the notice period during probation? After confirmation? (In days or months.) | | P2.1, P2.2 |
| P2 | Do some contracts or staff groups have a different notice period? | | Group scope or EMP1 override |
| P3 | Is notice counted in calendar days or working days? | | F-9 (today: calendar days) · E-8 |
| P4 | If the last working day falls on a holiday or weekly off, is it moved? | | E-8 |
| P5 | Who approves a resignation, and who formally accepts it? | | C5 chain `resignation` (today: manager, then HR Admin) |
| P6 | Do you allow notice buy-out or waiver? Who decides? | | Spec 47 shortfall decision |
| P7 | Can a resignation be withdrawn after it is accepted? Who decides? | | G-37 (today: not after acceptance) |

## Q. Joining (onboarding)

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| Q1 | Please share your joining checklist: each task, who does it (HR, IT, admin, finance, the manager, the new joiner), and when (for example "3 days before joining"). | | C4 items |
| Q2 | Is the checklist different by department, designation or company? | | C4 match · F-13 |
| Q3 | Which documents must a new joiner provide? | | Spec 36 document types |
| Q4 | For how many days after joining should the new joiner be able to edit their joining form? | | T7 `joiningFormDays` |

## R. Approvals

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| R1 | Who approves leave? Is there more than one level? Does it depend on the leave type or length? | | C5 chain `leave` |
| R2 | How long may each approver take before the request is escalated (hours or days)? | | C5 `slaHours` (working time, spec 63) |
| R3 | When an approver is on leave, who should act in their place? | | C6 delegation · spec 63 |
| R4 | Can managers hand over their approvals while away? For at most how many days? | | T14 |

## S. Messages, announcements and policies

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| S1 | Should non-urgent emails be held overnight? Between which times? | | T2, T3 |
| S2 | Would people prefer one daily summary email for reminders? At what time? | | T4, T5 |
| S3 | Which policy documents should employees read and acknowledge in the system? By how many days after publishing? | | C7 · G-36 |
| S4 | Should company announcements also be sent by email, or only shown in the app? | | G-37 (today: app only) |

## T. Biometric devices (only if you use them)

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| T1 | Device make, model, number of devices and where they are. | | D19 · Q-1 |
| T2 | How does attendance data leave the devices today: the device sends it to a server, it goes through the vendor's software or cloud, or someone exports a file? Please share a sample export file. | | Q-1 · spec 73 adapter order |
| T3 | Does each person have the same user number on every device? | | Spec 74 tenant-wide mapping |
| T4 | How often do devices send data? After how long without data should someone be alerted? | | T12 |
| T5 | How far may a device clock be off before its punches should be checked? | | T13 |

## U. Company single sign-on (only if wanted)

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| U1 | Do you want employees to sign in with their company account? Which provider (for example Microsoft or Google)? | | SSO demand · T15, T17 |
| U2 | Should password sign-in be switched off? Which administrators should keep a password as a fallback? | | T18, T19 |
| U3 | Does your provider already require a second factor (MFA) at sign-in? | | T20 · G-37 |

## V. Payroll handover and reports

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| V1 | Which payroll software do you use? What file or columns does it need for attendance and leave each month? Please share a sample. | | D17 · G-49 |
| V2 | How do you count loss of pay today (for example an absent day = 1, a half-day absence = 0.5)? | | F-22 |
| V3 | How should payroll see people who joined or left during the month? | | G-26 |
| V4 | Which reports do you want, for whom, and how often (daily, weekly, monthly)? | | C9 · spec 68 |
| V5 | When you count headcount, should contractors and people serving notice be included? | | D-10 |

## W. Going live

| # | Question | Your answer | For the HRMS team |
|---|---|---|---|
| W1 | What is the planned go-live date and the first attendance month to run fully in the system? | | Spec 76 pilot month |
| W2 | Who will prepare everyone's opening leave balances on the go-live date, and in what form? | | D15 · EMP5 |
| W3 | Who will sign off the pilot month, and who can check worked examples of attendance and leave calculations? | | Spec 76 UAT and domain sign-off |
| W4 | Roughly how many people punch in during the busiest minute at shift start? How many people use the system at month end? | | D-8 · D21 |
| W5 | Could about 5 employees and 2 managers spare 15 minutes each to try the app on their phones? | | Spec 76 §9 usability sessions |

---

*126 questions in 23 sections. Thank you. Anything not covered here can be added in your own words at the end.*
