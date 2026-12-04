import type { DocumentChecklistItem, DocumentSensitiveGroup, DocumentStatus } from "@hrms/shared";

/** What a document's state means to the person looking at it. "Uploaded" is not "available" — the scan comes first. */
export const DOCUMENT_STATUS_LABELS: Record<DocumentStatus, string> = {
  awaiting_upload: "Uploading",
  pending_scan: "Scanning",
  clean: "Available",
  quarantined: "Quarantined",
  removed: "Removed",
};

export const CHECKLIST_LABELS: Record<DocumentChecklistItem["state"], string> = {
  requested: "Requested",
  pending_scan: "Scanning",
  done: "Received",
};

/** The status-badge tone key for a checklist state (lib/status.ts). */
export const CHECKLIST_TONE: Record<DocumentChecklistItem["state"], string> = {
  requested: "expiring",
  pending_scan: "pending_scan",
  done: "clean",
};

export const SENSITIVE_LABELS: Record<DocumentSensitiveGroup, string> = {
  medical: "Medical",
  disciplinary: "Disciplinary",
};

/** 1 536 → "1.5 KB". Binary units, one decimal under 10. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value)} ${units[unit]}`;
}

/** "In 12 days", "Today", "Expired 3 days ago". */
export function daysLeftLabel(daysLeft: number): string {
  if (daysLeft === 0) return "Today";
  if (daysLeft > 0) return `In ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;
  const ago = -daysLeft;
  return `Expired ${ago} day${ago === 1 ? "" : "s"} ago`;
}

/** The badge tone for how close an expiry is: past (red), within a fortnight (amber), further out (blue). */
export function daysLeftTone(daysLeft: number): string {
  if (daysLeft < 0) return "expired";
  if (daysLeft <= 15) return "expiring";
  return "queued";
}

/** "60, 15" typed into the reminders field → [60, 15]; null when it is not a list of whole numbers. */
export function parseLeadDays(text: string): number[] | null {
  const parts = text
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.some((part) => !/^\d+$/.test(part))) return null;
  return parts.map(Number);
}

/** The reminders a type sends, as a sentence: "60 and 15 days before". */
export function leadDaysLabel(days: readonly number[]): string {
  if (days.length === 0) return "None";
  const sorted = [...days].sort((a, b) => b - a);
  const list = sorted.length === 1 ? `${sorted[0]}` : `${sorted.slice(0, -1).join(", ")} and ${sorted.at(-1)}`;
  return `${list} day${sorted.length === 1 && sorted[0] === 1 ? "" : "s"} before`;
}
