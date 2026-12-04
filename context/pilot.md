# Pilot Customer (D-2)

Spec 44 §1. PRD §18 makes Phase 2 depend on "Phase 1; real policy documents from the pilot customer", and §20 D-2 must be closed "before Phase 2 design".

> **Status (2026-12-02): no pilot customer is named.** Every field below is open. Nothing in this file may be filled with a guess; a field stays "Open" until the owner (Aditya) confirms it.
>
> **No personal data of the customer's employees goes into this file or any other committed file** (PRD §17 "Test data"). Company-level facts only: counts, branch states, tool names, role titles of contacts. Policy documents themselves are kept outside the repository; only the rules extracted from them go into `phase-2-policy-coverage.md`.

## Profile

| Field | Value | Source / confirmed by |
|---|---|---|
| Customer (company name or code name) | Open | — |
| Segment (PRD §3) | Open. PRD recommendation: a 100–300 employee company with two branches (D-2) | — |
| Legal entities | Open | — |
| Branches and their states | Open (needed for spec 44 §4 "State shops and establishments" and specs 48–50) | — |
| Headcount (employees; contractors and notice-period employees counted separately — see D-10) | Open | — |
| Shifts in use (fixed, rotating, night/crossing, flexible) | Open (spec 49) | — |
| Current tools: attendance (spreadsheet, biometric export, app) | Open | — |
| Current tools: attendance devices (make, model, firmware, push / gateway / file export) | Open (Q-1; decides specs 73–74) | — |
| Current tools: payroll | Open | — |
| Identity provider / SSO need | Open (decides spec 75) | — |
| Real volumes for D-8: employees, punches in the busiest minute of a shift start, concurrent users at month-end | Open (spec 76 performance run) | — |

## Contacts (role titles only)

| Role at the customer | Purpose | Name kept in |
|---|---|---|
| Open | Policy owner (HR) — answers questions on the documents | Outside the repository |
| Open | Legal / counsel — D-12 and §13 review | Outside the repository |
| Open | IT — devices (Q-1) and SSO | Outside the repository |

## Documents received

See the intake checklist in [phase-2-policy-coverage.md](phase-2-policy-coverage.md#1-document-intake). **None received as of 2026-12-02.**

## Review dates

| Review | Date | Outcome |
|---|---|---|
| Policy intake walkthrough with the customer's HR | Not scheduled | — |
| Counsel review of seeded defaults (spec 44 §4) | Not scheduled | — |
| D-12 monitoring review (before spec 52 is switched on for the pilot) | Not scheduled | — |
| Persona interviews (Q-2: five to eight) | Not scheduled | — |

## If no pilot is signed when Phase 2 must start

Spec 44 notes: record the stand-in — **a synthetic two-branch company built from the PRD's §3 segment** — as a deviation signed off by Aditya and logged in `decisions-made.md` ("Phase 2 kickoff", P2K-1). That deviation is **proposed, not signed off**. Even with it, the Phase 2 gate (spec 76) still needs a real pilot month.
