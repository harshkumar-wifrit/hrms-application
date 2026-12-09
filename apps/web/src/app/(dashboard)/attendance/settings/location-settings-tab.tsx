"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiClient } from "@/lib/api-client";

type Settings = { locationCaptureEnabled: boolean; punchLocationRetentionDays: number; missingPunchNoticeAt: string;
  locationNoticeVersion: number; locationNoticeText: string | null };
export function LocationSettingsTab() {
  const [settings, setSettings] = useState<Settings | null>(null); const [notice, setNotice] = useState("");
  const [reason, setReason] = useState(""); const [error, setError] = useState<string | null>(null); const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { const value = await apiClient<Settings>("/api/attendance/location-settings"); setSettings(value); setNotice(value.locationNoticeText ?? ""); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Settings could not be loaded."); } };
  useEffect(() => { queueMicrotask(() => void load()); }, []);
  const save = async () => { if (!settings) return; setBusy(true); setMessage(null);
    try { const updated = await apiClient<Settings>("/api/attendance/location-settings", { method: "PATCH", body: {
      locationCaptureEnabled: settings.locationCaptureEnabled, punchLocationRetentionDays: settings.punchLocationRetentionDays,
      missingPunchNoticeAt: settings.missingPunchNoticeAt, reason } }); setSettings(updated); setMessage("Attendance settings saved."); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Settings could not be saved."); }
    finally { setBusy(false); } };
  const publish = async () => { setBusy(true); setMessage(null);
    try { const updated = await apiClient<{ locationNoticeVersion: number; locationNoticeText: string }>("/api/attendance/location-notice", { method: "POST", body: { text: notice, reason } });
      setSettings((old) => old ? { ...old, ...updated } : old); setMessage(`Notice version ${updated.locationNoticeVersion} published.`); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Notice could not be published."); }
    finally { setBusy(false); } };
  return <div className="max-w-3xl space-y-5"><div><h2 className="text-lg font-semibold">Attendance location privacy</h2><p className="text-sm text-muted-foreground">Location is captured only at punch time when both the company switch and the employee&apos;s attendance rule permit it. Confirm the customer&apos;s legal review before enabling capture.</p></div>
    {error && <p role="alert" className="text-sm text-destructive">{error} <Button variant="outline" onClick={() => void load()}>Retry</Button></p>}
    {message && <p role="status" className="text-sm text-success">{message}</p>}
    {!settings ? <p>Loading settings…</p> : <div className="space-y-4 rounded-xl border p-4">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.locationCaptureEnabled} onChange={(event) => setSettings({ ...settings, locationCaptureEnabled: event.target.checked })} />Enable location capture</label>
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Keep punch coordinates for days<Input type="number" min={1} max={3650} value={settings.punchLocationRetentionDays} onChange={(event) => setSettings({ ...settings, punchLocationRetentionDays: Number(event.target.value) })} /></label>
      <label className="text-sm">Missing punch notice time<Input type="time" value={settings.missingPunchNoticeAt} onChange={(event) => setSettings({ ...settings, missingPunchNoticeAt: event.target.value })} /></label></div>
      <label className="block text-sm">Reason and legal review confirmation<Textarea rows={2} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Record the customer's legal review outcome and purpose" /></label>
      <Button disabled={busy} onClick={() => void save()}>Save settings</Button>
    </div>}
    <div className="space-y-3 rounded-xl border p-4"><h3 className="font-semibold">Employee privacy notice {settings ? `· version ${settings.locationNoticeVersion}` : ""}</h3>
      <p className="text-sm text-muted-foreground">Explain what is captured, when and why; who can see it; retention; that tracking is not continuous; and that location exceptions never reject a punch. A new version requires acknowledgement again.</p>
      <label className="block text-sm">Notice text<Textarea rows={8} value={notice} onChange={(event) => setNotice(event.target.value)} /></label>
      <Button variant="outline" disabled={busy || notice.trim().length < 100 || !reason.trim()} onClick={() => void publish()}>Publish new version</Button>
    </div>
  </div>;
}
