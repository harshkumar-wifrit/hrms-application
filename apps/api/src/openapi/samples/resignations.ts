import type { ResponseSample } from "../response-samples.js";
import { cuid } from "./world.js";

const item = {
  id: cuid("resignation:aarav"), employee: { id: cuid("employee:aarav"), name: "Aarav Sharma", code: "ACM-0142" },
  manager: { id: cuid("employee:priya"), name: "Priya Mehta" }, category: "career", reason: "New opportunity",
  submittedOn: "2026-03-01", preferredLastWorkingDay: "2026-04-30", proposedLastWorkingDay: "2026-04-30",
  agreedLastWorkingDay: null, notice: { length: 60, unit: "days", source: "policy", policyVersion: 2, shortfallDays: 0 },
  requestedDecision: "none", finalDecision: null, status: "pending", approvalRequestId: cuid("approval:resignation:aarav"),
  createdAt: "2026-03-01T08:00:00.000Z",
};

export const RESIGNATION_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "resignation.listMine": { 200: { example: { items: [item] } } },
  "resignation.listManaged": { 200: { example: { items: [item] } } },
  "resignation.getMine": { 200: { example: { item } } },
  "resignation.getForApproval": { 200: { example: { item } } },
  "resignation.getManaged": { 200: { example: { item } } },
  "resignation.submit": { 201: { example: { item } } },
  "resignation.withdraw": { 200: { example: { item: { ...item, status: "withdrawn" } } } },
  "resignation.resubmit": { 200: { example: { item } } },
  "resignation.prepareAcceptance": { 200: { example: { item: { ...item, agreedLastWorkingDay: "2026-04-30", finalDecision: "none" } } } },
};
