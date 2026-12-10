// User-facing wording for attendance review flags. The stored flag names never change; only the display does.
const FLAG_LABELS: Record<string, string> = {
  location_imprecise: "Low Location Accuracy",
  out_of_fence: "Outside Office Boundary",
  location_unavailable: "Location Unavailable",
  offline_sync: "Offline sync",
  clock_drift: "Clock drift",
  auto_clock_out: "Automatic Clock Out",
};

export function flagLabel(flag: string): string {
  return FLAG_LABELS[flag] ?? flag.replaceAll("_", " ");
}

export const REVIEW_FLAGS = ["out_of_fence", "location_unavailable", "location_imprecise", "offline_sync", "clock_drift", "auto_clock_out"] as const;
