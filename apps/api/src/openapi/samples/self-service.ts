// Self service (spec 40): an employee's requests to change their own record. `lines` are the masked summary
// profile-change-service.ts stores — a bank or ID number shows `•••• ` and its last four, an IFSC never shows (it reads
// "On record" → "New IFSC provided"), and an address is the whole formatted address. The full values are encrypted until
// the request closes and are never returned. The request behind each change is the one in the approvals samples.
import type { ResponseSample } from "../response-samples.js";
import { apiError } from "./errors.js";
import { ADDRESS_CHANGE, PROFILE_CHANGE } from "./world.js";

const BANK_LINES = [
  { label: "Account number", from: "•••• 6789", to: "•••• 4321" },
  { label: "IFSC", from: "On record", to: "New IFSC provided" },
  { label: "Bank", from: "Example Bank", to: "Demo Savings Bank" },
  { label: "Account holder", from: "Aarav Sharma", to: "Aarav Sharma" },
  { label: "Salary paid here from", from: null, to: "2027-01-01" },
];

const BANK_CHANGE = {
  id: PROFILE_CHANGE.changeId,
  kind: "bank_account",
  label: "Bank account",
  statutoryType: null,
  status: "pending",
  requestId: PROFILE_CHANGE.requestId,
  lines: BANK_LINES,
  createdAt: PROFILE_CHANGE.submittedAt,
  decidedAt: null,
};

const ADDRESS = {
  id: ADDRESS_CHANGE.changeId,
  kind: "address",
  label: "Address",
  statutoryType: null,
  status: "approved",
  requestId: ADDRESS_CHANGE.requestId,
  lines: [
    {
      label: "Current address",
      from: "PG 4, Koramangala 5th Block, Bengaluru, Karnataka, 560095, India",
      to: "Flat 302, Lakeside Residency, Varthur Road, Bengaluru, Karnataka, 560087, India",
    },
  ],
  createdAt: ADDRESS_CHANGE.submittedAt,
  decidedAt: ADDRESS_CHANGE.decidedAt,
};

export const SELF_SERVICE_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "selfService.listProfileChanges": { 200: { example: { items: [BANK_CHANGE, ADDRESS] } } },
  "selfService.submitProfileChange": {
    201: { example: { item: BANK_CHANGE } },
    409: {
      examples: {
        alreadyWaiting: { summary: "A change of the same kind is already waiting", value: apiError("CONFLICT", "This already has a request waiting for approval") },
        noChain: {
          summary: "HR has not published a `profile_change` chain",
          value: apiError("CONFLICT", "No approval chain is set up for profile change requests yet, so this can't be submitted. Ask your HR administrator to set one up."),
        },
      },
    },
  },
  "selfService.getProfileChange": {
    200: {
      examples: {
        bankChange: { summary: "A bank change: the same masked lines for the requester and for every approver", value: { item: BANK_CHANGE } },
        addressForRequester: { summary: "An approved address change, as the requester sees it", value: { item: ADDRESS } },
        addressWithoutPersonalAccess: {
          summary: "The same address change for a viewer whose roles do not reach the employee's personal profile",
          value: { item: { ...ADDRESS, lines: [{ label: "Current address", from: "On file", to: "Updated address provided" }] } },
        },
      },
    },
  },
  "selfService.resubmitProfileChange": {
    200: {
      examples: {
        resubmitted: {
          summary: "Corrected after being sent back: pending again, on the same approval request (a new round)",
          value: { item: { ...BANK_CHANGE, lines: BANK_LINES.map((line) => (line.label === "Account holder" ? { ...line, to: "Aarav K. Sharma" } : line)) } },
        },
      },
    },
    409: { examples: { notSentBack: { summary: "Only a sent-back request can be resubmitted", value: apiError("CONFLICT", "Only a request that was sent back to you can be changed and resubmitted") } } },
  },
};
