"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CalendarDays, Send } from "lucide-react";
import { toast } from "sonner";
import {
  JOINING_ITEM_STATUS_LABELS,
  type JoiningFormItemView,
  type MyJoiningResponse,
} from "@hrms/shared";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatDay } from "../../core-hr/onboarding/onboarding-format";
import { DocumentUpload, SectionEditor } from "./joining-sections";

export function JoiningForm() {
  const [data, setData] = useState<MyJoiningResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    let ignore = false;
    apiClient<MyJoiningResponse>("/api/ess/joining")
      .then((body) => { if (!ignore) { setData(body); setError(null); } })
      .catch((err) => {
        if (ignore) return;
        if (err instanceof ApiError && err.status === 404) setNotFound(true);
        else setError(err instanceof ApiError ? err.message : "Could not load your joining form.");
      });
    return () => { ignore = true; };
  }, [version]);

  if (notFound) return <EmptyState title="No joining form" description="Your joining form appears here when HR adds you with a joining date ahead." />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <LoadingState variant="cards" count={4} />;

  const done = data.items.filter((item) => item.status === "verified").length;
  const sections = data.items.filter((item) => item.kind === "section");
  const documents = data.items.filter((item) => item.kind === "document");

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Your joining form</h1>
        <p className="text-sm text-muted-foreground">
          Welcome, {data.employee.name}. Fill in each part and send it to HR to check. You join on {formatDay(data.joiningDate)}.
        </p>
      </header>
      <Card className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-center gap-2 text-sm">
          <CalendarDays aria-hidden="true" className="size-4" />
          {data.formOpen ? `You can change this form until ${formatDay(data.formClosesOn)}.` : "This form is closed. Ask for changes through Requests."}
        </p>
        <p className="text-sm font-medium" aria-live="polite">{done} of {data.items.length} verified</p>
      </Card>

      <section aria-labelledby="sections-heading" className="flex flex-col gap-3">
        <h2 id="sections-heading" className="text-lg font-semibold">Your details</h2>
        {sections.map((item) => (
          <ItemCard key={item.key} item={item} formOpen={data.formOpen} onChanged={setData}>
            <SectionEditor item={item} data={data} disabled={!editable(item, data.formOpen)} onSaved={setData} />
          </ItemCard>
        ))}
      </section>

      {documents.length > 0 && (
        <section aria-labelledby="documents-heading" className="flex flex-col gap-3">
          <h2 id="documents-heading" className="text-lg font-semibold">Documents to upload</h2>
          {documents.map((item) => (
            <ItemCard key={item.key} item={item} formOpen={data.formOpen} onChanged={setData}>
              <DocumentUpload item={item} data={data} disabled={!editable(item, data.formOpen)} onUploaded={reload} />
            </ItemCard>
          ))}
        </section>
      )}
    </div>
  );
}

const editable = (item: JoiningFormItemView, formOpen: boolean): boolean => formOpen && (item.status === "not_started" || item.status === "returned");

function ItemCard({ item, formOpen, onChanged, children }: { item: JoiningFormItemView; formOpen: boolean; onChanged: (data: MyJoiningResponse) => void; children: React.ReactNode }) {
  const [working, setWorking] = useState(false);
  const submit = async () => {
    setWorking(true);
    try {
      onChanged(await apiClient<MyJoiningResponse>(`/api/ess/joining/items/${encodeURIComponent(item.key)}/submit`, { method: "POST" }));
      toast.success(`${item.label} sent to HR`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not send it.");
    } finally {
      setWorking(false);
    }
  };
  const headingId = `item-${item.key.replace(/[^a-z0-9]/gi, "-")}`;
  return (
    <Card className="flex flex-col gap-3 p-4" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="font-medium">{item.label}</h3>
        <StatusBadge status={item.status} label={JOINING_ITEM_STATUS_LABELS[item.status]} />
      </div>
      {item.status === "returned" && item.returnReason && (
        <p role="alert" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning-soft p-3 text-sm">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span><span className="font-medium">HR returned this: </span>{item.returnReason}</span>
        </p>
      )}
      {children}
      {editable(item, formOpen) && (
        <div>
          <Button variant="outline" size="sm" onClick={submit} disabled={working || !item.hasData}>
            <Send />Send to HR
          </Button>
          {!item.hasData && <span className="ml-2 text-xs text-muted-foreground">Save it first.</span>}
        </div>
      )}
    </Card>
  );
}
