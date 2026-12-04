"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, Eye, Plus, Save, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  DUE_OFFSET_MAX,
  DUE_OFFSET_MIN,
  ONBOARDING_MATCH_LABELS,
  ONBOARDING_MATCH_TYPES,
  ONBOARDING_OWNER_LABELS,
  ONBOARDING_OWNER_TYPES,
  REMINDER_LEAD_MAX,
  type OnboardingMatchType,
  type OnboardingOwner,
  type OnboardingPreview,
  type OnboardingTemplateDetail,
  type OnboardingTemplateItem,
  type OnboardingTemplateListResponse,
} from "@hrms/shared";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatDay, offsetLabel } from "../../core-hr/onboarding/onboarding-format";

const SELECT = "h-9 w-full rounded-md border bg-background px-3 text-sm";
const message = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

export function OnboardingSettingsPage() {
  const [data, setData] = useState<OnboardingTemplateListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    let ignore = false;
    apiClient<OnboardingTemplateListResponse>("/api/onboarding/templates")
      .then((body) => {
        if (ignore) return;
        setData(body);
        setSelected((current) => current ?? body.items.find((item) => !item.archived)?.id ?? null);
      })
      .catch((err) => { if (!ignore) setError(message(err, "Could not load the templates.")); });
    return () => { ignore = true; };
  }, [version]);

  if (error) return <ErrorState message={error} onRetry={refresh} />;
  if (!data) return <LoadingState />;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <JoiningWindowCard days={data.joiningFormDays} onSaved={refresh} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <NewTemplateCard options={data.options} onCreated={(id) => { setSelected(id); refresh(); }} />
          {data.items.length === 0 ? (
            <EmptyState title="No templates yet" description="Without one, confirming a joining creates no tasks." />
          ) : (
            <ul className="flex flex-col gap-2" aria-label="Templates">
              {data.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(item.id)}
                    aria-current={selected === item.id}
                    className="w-full rounded-xl border p-3 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:border-primary aria-[current=true]:bg-muted"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{item.name}</span>
                      {item.archived ? <StatusBadge status="inactive" label="Archived" /> : item.hasDraft ? <StatusBadge status="draft" label="Draft" /> : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {item.matchLabel} · {item.publishedVersion ? `v${item.publishedVersion}, ${item.itemCount} items` : "not published"}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {selected && <TemplateEditor key={`${selected}:${version}`} id={selected} options={data.options} onChanged={refresh} />}
      </div>
    </div>
  );
}

function JoiningWindowCard({ days, onSaved }: { days: number; onSaved: () => void }) {
  const [value, setValue] = useState(String(days));
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const save = async () => {
    setWorking(true);
    try {
      await apiClient("/api/onboarding/settings", { method: "PUT", body: { joiningFormDays: Number(value), reason } });
      toast.success("Saved");
      setReason("");
      onSaved();
    } catch (err) {
      toast.error(message(err, "Could not save."));
    } finally {
      setWorking(false);
    }
  };
  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="font-semibold">Joining form window</h2>
      <p className="text-sm text-muted-foreground">How many days after the joining date a joiner can still change their joining form. After that, changes go through Requests.</p>
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr_auto] sm:items-end">
        <label className="grid gap-1 text-sm">Days<Input type="number" min={0} max={365} value={value} onChange={(event) => setValue(event.target.value)} /></label>
        <label className="grid gap-1 text-sm">Reason<Input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <Button onClick={save} disabled={working || reason.trim().length < 3 || value === String(days)}>Save</Button>
      </div>
    </Card>
  );
}

function NewTemplateCard({ options, onCreated }: { options: OnboardingTemplateListResponse["options"]; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [matchType, setMatchType] = useState<OnboardingMatchType>("all");
  const [matchId, setMatchId] = useState("");
  const [working, setWorking] = useState(false);
  const targets = matchType === "entity" ? options.entities : matchType === "department" ? options.departments : matchType === "designation" ? options.designations : [];
  const create = async () => {
    setWorking(true);
    try {
      const created = await apiClient<{ item: OnboardingTemplateDetail }>("/api/onboarding/templates", { method: "POST", body: { name, matchType, matchId: matchType === "all" ? null : matchId } });
      toast.success("Template created");
      setName("");
      onCreated(created.item.id);
    } catch (err) {
      toast.error(message(err, "Could not create the template."));
    } finally {
      setWorking(false);
    }
  };
  return (
    <details className="rounded-xl border p-3">
      <summary className="cursor-pointer text-sm font-medium">New template</summary>
      <div className="mt-3 grid gap-3">
        <label className="grid gap-1 text-sm">Name<Input value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="grid gap-1 text-sm">For
          <select className={SELECT} value={matchType} onChange={(event) => { setMatchType(event.target.value as OnboardingMatchType); setMatchId(""); }}>
            {ONBOARDING_MATCH_TYPES.map((type) => <option key={type} value={type}>{ONBOARDING_MATCH_LABELS[type]}</option>)}
          </select>
        </label>
        {matchType !== "all" && (
          <label className="grid gap-1 text-sm">{ONBOARDING_MATCH_LABELS[matchType]}
            <select className={SELECT} value={matchId} onChange={(event) => setMatchId(event.target.value)}>
              <option value="">Choose…</option>
              {targets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
            </select>
          </label>
        )}
        <Button onClick={create} disabled={working || !name.trim() || (matchType !== "all" && !matchId)}><Plus />Create</Button>
      </div>
    </details>
  );
}

const slug = (title: string, taken: Set<string>): string => {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "item";
  let key = base;
  for (let n = 2; taken.has(key); n += 1) key = `${base}-${n}`.slice(0, 40);
  return key;
};

function TemplateEditor({ id, options, onChanged }: { id: string; options: OnboardingTemplateListResponse["options"]; onChanged: () => void }) {
  const [template, setTemplate] = useState<OnboardingTemplateDetail | null>(null);
  const [items, setItems] = useState<OnboardingTemplateItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [reason, setReason] = useState("");
  const [sampleDate, setSampleDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<OnboardingPreview | null>(null);

  useEffect(() => {
    let ignore = false;
    apiClient<{ item: OnboardingTemplateDetail }>(`/api/onboarding/templates/${id}`)
      .then((body) => {
        if (ignore) return;
        setTemplate(body.item);
        const source = body.item.versions.find((version) => version.status === "draft") ?? body.item.versions.find((version) => version.status === "published");
        setItems(source?.items ?? []);
      })
      .catch((err) => { if (!ignore) setError(message(err, "Could not load the template.")); });
    return () => { ignore = true; };
  }, [id]);

  const draft = useMemo(() => template?.versions.find((version) => version.status === "draft") ?? null, [template]);
  if (error) return <ErrorState message={error} />;
  if (!template) return <LoadingState variant="cards" count={2} />;

  const run = async (call: () => Promise<{ item: OnboardingTemplateDetail }>, success: string) => {
    setWorking(true);
    try {
      const body = await call();
      setTemplate(body.item);
      toast.success(success);
      onChanged();
    } catch (err) {
      toast.error(message(err, "Something went wrong."));
    } finally {
      setWorking(false);
    }
  };
  const saveDraft = () => run(() => apiClient(`/api/onboarding/templates/${id}/draft`, { method: "PUT", body: { items, changeReason: reason || null } }), "Draft saved");
  const publish = () => run(async () => {
    await apiClient(`/api/onboarding/templates/${id}/draft`, { method: "PUT", body: { items, changeReason: reason || null } });
    return apiClient(`/api/onboarding/templates/${id}/publish`, { method: "POST", body: { changeReason: reason } });
  }, "Published");
  const discard = () => run(() => apiClient(`/api/onboarding/templates/${id}/draft`, { method: "DELETE" }), "Draft discarded");
  const archive = () => run(() => apiClient(`/api/onboarding/templates/${id}/archive`, { method: "POST", body: { reason } }), "Template archived");
  const runPreview = async () => {
    try {
      setPreview(await apiClient<OnboardingPreview>("/api/onboarding/templates/preview", { method: "POST", body: { templateId: id, items, sample: { joiningDate: sampleDate } } }));
    } catch (err) {
      toast.error(message(err, "Could not preview."));
    }
  };

  const update = (index: number, next: Partial<OnboardingTemplateItem>) => setItems(items.map((item, i) => (i === index ? { ...item, ...next } : item)));
  const readOnly = template.archived;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">{template.name}</h2>
            <p className="text-sm text-muted-foreground">{template.matchLabel} · {template.publishedVersion ? `version ${template.publishedVersion} in use` : "not published yet"}{draft ? ` · draft v${draft.version}` : ""}</p>
          </div>
        </div>
        <ul className="flex flex-col gap-3" aria-label="Items">
          {items.length === 0 && <li className="text-sm text-muted-foreground">No items yet.</li>}
          {items.map((item, index) => (
            <li key={item.key} className="grid gap-3 rounded-lg border p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1 text-sm">Task<Input value={item.title} disabled={readOnly} onChange={(event) => update(index, { title: event.target.value })} /></label>
                <OwnerField value={item.owner} options={options} disabled={readOnly} onChange={(owner) => update(index, { owner })} />
                <label className="grid gap-1 text-sm">Due (days from joining; negative = before)
                  <Input type="number" min={DUE_OFFSET_MIN} max={DUE_OFFSET_MAX} value={item.dueOffsetDays} disabled={readOnly} onChange={(event) => update(index, { dueOffsetDays: Number(event.target.value) })} />
                  <span className="text-xs text-muted-foreground">{offsetLabel(item.dueOffsetDays)}</span>
                </label>
                <label className="grid gap-1 text-sm">Reminder (days before due; 0 = none)
                  <Input type="number" min={0} max={REMINDER_LEAD_MAX} value={item.reminderLeadDays} disabled={readOnly} onChange={(event) => update(index, { reminderLeadDays: Number(event.target.value) })} />
                </label>
              </div>
              <label className="grid gap-1 text-sm">Description (optional)<Textarea value={item.description ?? ""} disabled={readOnly} onChange={(event) => update(index, { description: event.target.value || null })} /></label>
              {!readOnly && (
                <div><Button size="sm" variant="ghost" onClick={() => setItems(items.filter((_, i) => i !== index))} aria-label={`Remove ${item.title || "item"}`}><Trash2 />Remove</Button></div>
              )}
            </li>
          ))}
        </ul>
        {!readOnly && (
          <>
            <div>
              <Button size="sm" variant="outline" onClick={() => setItems([...items, { key: slug(`item ${items.length + 1}`, new Set(items.map((item) => item.key))), title: "", description: null, owner: { type: "manager" }, dueOffsetDays: 0, reminderLeadDays: 1 }])}>
                <Plus />Add item
              </Button>
            </div>
            <label className="grid gap-1 text-sm">Why this change (needed to publish or archive)<Input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={saveDraft} disabled={working}><Save />Save draft</Button>
              <Button onClick={publish} disabled={working || reason.trim().length < 3 || items.length === 0}><Send />Publish</Button>
              {draft && <Button variant="ghost" onClick={discard} disabled={working}>Discard draft</Button>}
              <Button variant="ghost" onClick={archive} disabled={working || reason.trim().length < 3}><Archive />Archive</Button>
            </div>
          </>
        )}
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <h3 className="font-semibold">Preview</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-sm">Sample joining date<Input type="date" value={sampleDate} onChange={(event) => setSampleDate(event.target.value)} /></label>
          <Button variant="outline" onClick={runPreview} disabled={!sampleDate}><Eye />Preview</Button>
        </div>
        {preview && (
          <ul className="flex flex-col divide-y text-sm" aria-label="Preview tasks">
            {preview.tasks.length === 0 && <li className="py-2 text-muted-foreground">No tasks.</li>}
            {preview.tasks.map((task) => (
              <li key={task.key} className="flex flex-wrap justify-between gap-2 py-2">
                <span className="font-medium">{task.title || "Untitled"}</span>
                <span className="text-muted-foreground">{task.ownerLabel} · due {formatDay(task.dueDate)}{task.reminderOn ? ` · reminder ${formatDay(task.reminderOn)}` : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex flex-col gap-2 p-4">
        <h3 className="font-semibold">Versions</h3>
        <ul className="flex flex-col divide-y text-sm">
          {template.versions.map((version) => (
            <li key={version.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>v{version.version} · {version.items.length} items{version.changeReason ? ` · ${version.changeReason}` : ""}</span>
              <span className="flex items-center gap-2 text-muted-foreground">
                {version.publishedBy ? `${version.publishedBy}, ${formatDay((version.publishedAt ?? version.createdAt).slice(0, 10))}` : `${version.createdBy}`}
                <StatusBadge status={version.status === "published" ? "active" : version.status === "superseded" ? "inactive" : "draft"} label={version.status === "published" ? "In use" : version.status === "superseded" ? "Superseded" : "Draft"} />
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function OwnerField({ value, options, disabled, onChange }: { value: OnboardingOwner; options: OnboardingTemplateListResponse["options"]; disabled: boolean; onChange: (owner: OnboardingOwner) => void }) {
  const setType = (type: (typeof ONBOARDING_OWNER_TYPES)[number]) => {
    if (type === "role") onChange({ type, roleId: options.roles[0]?.id ?? "" });
    else if (type === "user") onChange({ type, userId: options.users[0]?.id ?? "" });
    else onChange({ type });
  };
  return (
    <div className="grid gap-1 text-sm">
      <label className="grid gap-1">Owner
        <select className={SELECT} value={value.type} disabled={disabled} onChange={(event) => setType(event.target.value as OnboardingOwner["type"])}>
          {ONBOARDING_OWNER_TYPES.map((type) => <option key={type} value={type}>{ONBOARDING_OWNER_LABELS[type]}</option>)}
        </select>
      </label>
      {value.type === "role" && (
        <select aria-label="Role" className={SELECT} value={value.roleId} disabled={disabled} onChange={(event) => onChange({ type: "role", roleId: event.target.value })}>
          {options.roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </select>
      )}
      {value.type === "user" && (
        <select aria-label="Person" className={SELECT} value={value.userId} disabled={disabled} onChange={(event) => onChange({ type: "user", userId: event.target.value })}>
          {options.users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
        </select>
      )}
    </div>
  );
}
