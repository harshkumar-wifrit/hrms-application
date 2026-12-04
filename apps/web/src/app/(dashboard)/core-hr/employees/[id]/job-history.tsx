"use client";

import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import {
  EMPLOYMENT_EVENT_LABELS,
  type EmploymentEventItem,
  type EmploymentHistoryResponse,
  type ReportingLineItem,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { Dash } from "./detail-list";
import { formatCalendarDate, formatDateTime } from "./employee-format";

function EventEntry({ event, timeZone }: { event: EmploymentEventItem; timeZone: string }) {
  return (
    <li className="group relative pb-5 pl-6 last:pb-0">
      {/* The rail and the dot: a plain vertical timeline, newest at the top. */}
      <span aria-hidden className="absolute top-1.5 bottom-0 left-[5px] w-px bg-border group-last:hidden" />
      <span aria-hidden className={`absolute top-1.5 left-0 size-[11px] rounded-full border-2 ${event.applied ? "border-primary bg-primary" : "border-primary bg-background"}`} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium">{EMPLOYMENT_EVENT_LABELS[event.type]}</span>
        <span className="text-sm text-muted-foreground">effective {formatCalendarDate(event.effectiveDate)}</span>
        {!event.applied && <Badge variant="outline">Scheduled</Badge>}
      </div>
      {event.changes.length > 0 && event.type !== "join" && (
        <ul className="mt-1.5 space-y-0.5 text-sm">
          {event.changes.map((change) => (
            <li key={change.label} className="wrap-break-word">
              <span className="text-muted-foreground">{change.label}:</span> {change.from ?? "none"} → {change.to ?? "none"}
            </li>
          ))}
        </ul>
      )}
      {event.type === "join" && (
        <ul className="mt-1.5 space-y-0.5 text-sm">
          {event.changes
            .filter((change) => change.to && change.label !== "Status")
            .map((change) => (
              <li key={change.label} className="wrap-break-word">
                <span className="text-muted-foreground">{change.label}:</span> {change.to}
              </li>
            ))}
        </ul>
      )}
      {event.reason && <p className="mt-1 text-sm wrap-break-word text-muted-foreground">“{event.reason}”</p>}
      <p className="mt-1 text-xs text-muted-foreground">
        Recorded by {event.recordedBy} · {formatDateTime(event.recordedAt, timeZone)}
      </p>
    </li>
  );
}

function lineSpan(line: ReportingLineItem): string {
  return line.effectiveTo
    ? `${formatCalendarDate(line.effectiveFrom)} – ${formatCalendarDate(line.effectiveTo)}`
    : `Since ${formatCalendarDate(line.effectiveFrom)}`;
}

/**
 * The Job tab's history (spec 35, EMP-002/EMP-007): every employment event newest first, and the dotted-line managers.
 * Read again whenever `reloadKey` changes (after a change is recorded). `canEdit` shows the dotted-line actions.
 */
export function JobHistory({
  employeeId,
  timeZone,
  today,
  reloadKey,
  canEdit,
  onAddDotted,
  onEndDotted,
}: {
  employeeId: string;
  timeZone: string;
  today: string;
  reloadKey: number;
  canEdit: boolean;
  onAddDotted: () => void;
  onEndDotted: (line: ReportingLineItem) => void;
}) {
  const [history, setHistory] = useState<EmploymentHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  // Every setState runs inside .then/.catch, never synchronously in the effect body.
  useEffect(() => {
    let ignore = false;
    apiClient<EmploymentHistoryResponse>(`/api/core-hr/employees/${employeeId}/history`)
      .then((response) => {
        if (ignore) return;
        setHistory(response);
        setError(null);
      })
      .catch((err) => {
        if (!ignore) setError(err instanceof ApiError ? err.message : "Could not load the history.");
      });
    return () => {
      ignore = true;
    };
  }, [employeeId, reloadKey, retry]);

  if (error) return <ErrorState message={error} onRetry={() => setRetry((count) => count + 1)} />;
  if (!history) return <LoadingState />;

  // Ended lines whose last day has passed are history; the rest are in force or still to come.
  const current = history.dottedLines.filter((line) => line.effectiveTo === null || line.effectiveTo >= today);
  const past = history.dottedLines.filter((line) => line.effectiveTo !== null && line.effectiveTo < today);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          {history.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">No employment history yet.</p>
          ) : (
            <ol>
              {history.events.map((event) => (
                <EventEntry key={event.id} event={event} timeZone={timeZone} />
              ))}
            </ol>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Dotted-line managers</CardTitle>
          {canEdit && (
            <CardAction>
              <Button variant="outline" size="sm" onClick={onAddDotted}>
                <Plus /> Add
              </Button>
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-xs text-muted-foreground">For day-to-day work and feedback. They have no access to this record.</p>
          {current.length === 0 && past.length === 0 && <Dash />}
          {current.map((line) => (
            <div key={line.id} className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium wrap-break-word">{line.manager.name}</p>
                <p className="text-muted-foreground">{lineSpan(line)}</p>
              </div>
              {canEdit && (
                <Button variant="ghost" size="sm" onClick={() => onEndDotted(line)}>
                  End
                </Button>
              )}
            </div>
          ))}
          {past.length > 0 && (
            <div className="space-y-2 border-t pt-3">
              <p className="text-xs font-medium text-muted-foreground">Ended</p>
              {past.map((line) => (
                <div key={line.id} className="text-muted-foreground">
                  <p className="wrap-break-word">{line.manager.name}</p>
                  <p className="text-xs">{lineSpan(line)}</p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
