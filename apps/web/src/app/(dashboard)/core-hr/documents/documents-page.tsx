"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, FileText, Pencil, Plus, ShieldAlert } from "lucide-react";
import type { DocumentTypeItem, ExpiringDocumentsResponse, QuarantinedDocumentItem } from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingState, ModuleLockedState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatCalendarDate, formatDateTime } from "../employees/[id]/employee-format";
import { daysLeftLabel, daysLeftTone, leadDaysLabel, SENSITIVE_LABELS } from "./document-format";
import { DocumentTypeSheet } from "./document-type-sheet";

type Failure = { kind: "locked" } | { kind: "error"; message: string };

const failureOf = (err: unknown): Failure =>
  err instanceof ApiError && err.code === "MODULE_LOCKED"
    ? { kind: "locked" }
    : { kind: "error", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };

/** GETs `path` whenever it or `version` changes. Every setState runs inside .then/.catch, never in the effect body. */
function useResource<T>(path: string, version: number): { data: T | null; failure: Failure | null; retry: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let ignore = false;
    apiClient<T>(path)
      .then((response) => {
        if (ignore) return;
        setData(response);
        setFailure(null);
      })
      .catch((err) => {
        if (!ignore) setFailure(failureOf(err));
      });
    return () => {
      ignore = true;
    };
  }, [path, version, attempt]);

  return { data, failure, retry: () => setAttempt((count) => count + 1) };
}

function FailureView({ failure, onRetry }: { failure: Failure; onRetry: () => void }) {
  return failure.kind === "locked" ? <ModuleLockedState /> : <ErrorState message={failure.message} onRetry={onRetry} />;
}

const WINDOWS = [30, 60, 90, 180] as const;

function EmployeeLink({ employee }: { employee: { id: string; name: string; code: string } }) {
  return (
    <Link href={`/core-hr/employees/${employee.id}`} className="font-medium hover:underline">
      {employee.name}
      <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">{employee.code}</span>
    </Link>
  );
}

/** RPT-O2 (basic): documents expiring soon, soonest first — the latest clean one of each type per employee. */
function ExpiringTab() {
  const [withinDays, setWithinDays] = useState<number>(90);
  const { data, failure, retry } = useResource<ExpiringDocumentsResponse>(`/api/documents/expiring?withinDays=${withinDays}`, 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Expiring documents</CardTitle>
        <CardDescription>Already expired ones are included. The employee and HR are reminded at each type&apos;s lead times.</CardDescription>
        <CardAction>
          <Select value={String(withinDays)} onValueChange={(next) => setWithinDays(Number(next))}>
            <SelectTrigger aria-label="Expiring within" className="w-[150px]">
              <SelectValue>{(value: string) => `Within ${value} days`}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {WINDOWS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  Within {days} days
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardAction>
      </CardHeader>
      <CardContent>
        {failure ? (
          <FailureView failure={failure} onRetry={retry} />
        ) : !data ? (
          <LoadingState />
        ) : data.items.length === 0 ? (
          <EmptyState icon={CalendarClock} title="Nothing expiring" description={`No document expires in the next ${data.withinDays} days.`} />
        ) : (
          <>
            {/* Phones: one card per document. */}
            <ul className="divide-y md:hidden">
              {data.items.map((item) => (
                <li key={item.id} className="space-y-1 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <EmployeeLink employee={item.employee} />
                    <StatusBadge status={daysLeftTone(item.daysLeft)} label={daysLeftLabel(item.daysLeft)} />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {item.type.name} · expires {formatCalendarDate(item.expiresOn)}
                  </p>
                  <p className="text-xs text-muted-foreground">Owner: {item.owner?.name ?? "HR"}</p>
                </li>
              ))}
            </ul>
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Employee</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead>Days left</TableHead>
                    <TableHead>Owner</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell>
                        <EmployeeLink employee={item.employee} />
                      </TableCell>
                      <TableCell>{item.type.name}</TableCell>
                      <TableCell>{formatCalendarDate(item.expiresOn)}</TableCell>
                      <TableCell>
                        <StatusBadge status={daysLeftTone(item.daysLeft)} label={daysLeftLabel(item.daysLeft)} />
                      </TableCell>
                      <TableCell>{item.owner?.name ?? <span className="text-muted-foreground">HR</span>}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Files the virus scan refused. They can't be opened by anyone; this is where an admin sees them and why. */
function QuarantinedTab({ timeZone }: { timeZone: string }) {
  const { data, failure, retry } = useResource<{ items: QuarantinedDocumentItem[] }>("/api/documents/quarantined", 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Quarantined</CardTitle>
        <CardDescription>Files the virus scan refused. Nobody can open them; ask the employee for a clean copy.</CardDescription>
      </CardHeader>
      <CardContent>
        {failure ? (
          <FailureView failure={failure} onRetry={retry} />
        ) : !data ? (
          <LoadingState />
        ) : data.items.length === 0 ? (
          <EmptyState icon={ShieldAlert} title="Nothing quarantined" description="Every uploaded file has passed its scan." />
        ) : (
          <ul className="divide-y">
            {data.items.map((item) => (
              <li key={item.id} className="space-y-1 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <EmployeeLink employee={item.employee} />
                  <StatusBadge status="quarantined" label="Quarantined" />
                </div>
                <p className="text-sm break-all">
                  {item.filename} <span className="text-muted-foreground">· {item.type.name}</span>
                </p>
                {item.quarantineReason && <p className="text-sm text-destructive">{item.quarantineReason}</p>}
                <p className="text-xs text-muted-foreground">
                  Uploaded {formatDateTime(item.uploadedAt, timeZone)}
                  {item.uploadedBy && <> by {item.uploadedBy.name}</>}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function WhoCanSee({ type }: { type: DocumentTypeItem }) {
  if (type.sensitiveGroup) return <span>HR with {SENSITIVE_LABELS[type.sensitiveGroup].toLowerCase()} access</span>;
  if (type.employeeCanUpload) return <span>HR · employee sees and uploads</span>;
  if (type.employeeCanView) return <span>HR · employee sees</span>;
  return <span>HR only</span>;
}

/** DOC-002: the tenant's document types. */
function TypesTab() {
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState<DocumentTypeItem | "new" | null>(null);
  const { data, failure, retry } = useResource<{ items: DocumentTypeItem[] }>("/api/documents/types", version);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Document types</CardTitle>
        <CardDescription>What HR collects, who can see it, and when people are reminded it expires.</CardDescription>
        <CardAction>
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus /> Add type
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {failure ? (
          <FailureView failure={failure} onRetry={retry} />
        ) : !data ? (
          <LoadingState />
        ) : data.items.length === 0 ? (
          <EmptyState icon={FileText} title="No document types" action={{ label: "Add a type", onClick: () => setEditing("new") }} />
        ) : (
          <ul className="divide-y">
            {data.items.map((type) => (
              <li key={type.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{type.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">{type.code}</span>
                    {type.isMandatory && <Badge variant="secondary">Mandatory</Badge>}
                    {type.sensitiveGroup && (
                      <Badge variant="outline">
                        <ShieldAlert /> {SENSITIVE_LABELS[type.sensitiveGroup]}
                      </Badge>
                    )}
                    {type.status === "inactive" && <StatusBadge status="inactive" label="Inactive" />}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    <WhoCanSee type={type} /> · Reminders: {leadDaysLabel(type.reminderLeadDays)}
                    {type.requiresExpiry && " · expiry date required"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {type.documentCount} document{type.documentCount === 1 ? "" : "s"}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => setEditing(type)}>
                  <Pencil /> Edit
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {editing && (
        <DocumentTypeSheet type={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => setVersion((current) => current + 1)} />
      )}
    </Card>
  );
}

/** Core HR → Documents (spec 36): what expires soon for everyone, and — for document admins — quarantine and the types. */
export function DocumentsPage({ canManage, timeZone }: { canManage: boolean; timeZone: string }) {
  const [tab, setTab] = useState("expiring");

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Documents</h1>
        <p className="text-sm text-muted-foreground">
          Employee documents across the company. Each employee&apos;s own documents are on the Documents tab of their record.
        </p>
      </div>

      <Tabs value={tab} onValueChange={(next) => setTab(String(next))}>
        <div className="overflow-x-auto">
          <TabsList variant="line">
            <TabsTrigger value="expiring">Expiring</TabsTrigger>
            {canManage && <TabsTrigger value="quarantined">Quarantined</TabsTrigger>}
            {canManage && <TabsTrigger value="types">Document types</TabsTrigger>}
          </TabsList>
        </div>
        <TabsContent value="expiring" className="pt-2">
          {tab === "expiring" && <ExpiringTab />}
        </TabsContent>
        {canManage && (
          <TabsContent value="quarantined" className="pt-2">
            {tab === "quarantined" && <QuarantinedTab timeZone={timeZone} />}
          </TabsContent>
        )}
        {canManage && (
          <TabsContent value="types" className="pt-2">
            {tab === "types" && <TypesTab />}
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
