import { toast } from "sonner";
import { apiDownload } from "@/lib/api-client";
import { messageOf } from "./holiday-types";

/** `GET /api/holidays/import-template`: `blank` is the header row only; `sample` adds illustrative rows dated in `year`. */
export const holidayTemplatePath = (year: number, kind: "blank" | "sample"): string => `/api/holidays/import-template?year=${year}&kind=${kind}`;

/** `GET /api/holidays/calendars/:id/export`: every holiday of the calendar in the import's columns. */
export const holidayExportPath = (calendarId: string): string => `/api/holidays/calendars/${encodeURIComponent(calendarId)}/export`;

/** Saves a CSV the API builds (the server names the file) and reports the outcome; resolves false on a refusal. */
export async function downloadHolidayCsv(path: string, done: string): Promise<boolean> {
  try {
    const { blob, fileName } = await apiDownload(path);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    toast.success(done);
    return true;
  } catch (err) {
    toast.error(messageOf(err, "The file could not be downloaded. Try again."));
    return false;
  }
}
