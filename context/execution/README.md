# HRMS execution package

Persistent project plan for the HRMS build. Created 23 Nov 2026. Replaces the session-scratchpad drafts as the source of truth.

Status: PROPOSED for owner review. Nothing here authorises a commit, merge, deployment or production migration.

## Files

| File | What it is | Owner |
|---|---|---|
| prd-traceability-authoritative.md | Requirement traceability matrix built from the PRD supplied on 23 Nov (521 rows: 326 PRD-keyed, 195 section-reference labels) | Engineering, updated with each change |
| progress-tracker.csv | One row per matrix entry: priority, status, wave, sprint, deployment status, evidence and missing work. 211 rows are TRIAGE (section-reference and role rows with no PRD ID to map by). | Engineering |
| development-roadmap.md | Dependency-ordered waves 0 to 6 with the ten required fields per feature | Product and engineering |
| sprint-plan-30-day.md | Four one-week sprints and release verification, Nov 23 to Dec 23 | Product owner |
| release-scope-v1.md | What is in and out of the first internal release | Product owner |
| blocker-and-risk-register.md | Production blockers (B-), decisions (DEC-), and risks (RSK-) | Product owner and engineering |
| decision-proposals.md | Five proposals: leave ledger, employee assignment, approval fallback, biometric pause, authoritative PRD copy | Product owner |
| definition-of-done-and-delivery.md | Definition of Done, environments, branching, CI/CD, testing strategy, production checklist, rollback | Engineering |
| progress-log.md | Dated log of completed work, evidence, corrections and open items | Engineering |

## Relationship to existing files (not overwritten)

- context/prd/hrms-prd.md: repo copy of the PRD. Same requirement identifiers as the PRD supplied on 23 Nov; formatting differs (see decision-proposals.md, Proposal 5). Not replaced until approved.
- context/prd-traceability.md: existing traceability file for the repo PRD copy (225 IDs; 32 Done, 13 Partial, 180 Not started). Its counts differ from the new matrix. Not overwritten until the owner decides how to merge (Proposal 5 and risk RSK-12).
- context/decisions-made.md: existing decision log. Proposals here are not entered there until approved; decision PRD-1 (biometric pause) is already recorded there.
- context/current-feature.md: unchanged.

## Reading order

1. sprint-plan-30-day.md and release-scope-v1.md (what happens by December 23)
2. blocker-and-risk-register.md (what must be decided, and by whom)
3. decision-proposals.md (the five decisions)
4. progress-log.md (what has been verified so far)
5. prd-traceability-authoritative.md and progress-tracker.csv (the full inventory)

## Counting rules

- Counts quote the matrix: 521 rows in total, 326 keyed by a PRD identifier or a named PRD item, 195 section-reference labels that this review assigned (PRD sections 10 to 17 have no IDs).
- COMPLETE means code exists and is supported by a file reference. It does not mean the test run passed unless progress-log.md records a run.
- Completion percentage quoted for release planning uses verified COMPLETE rows only, and must be restated after each sprint.
