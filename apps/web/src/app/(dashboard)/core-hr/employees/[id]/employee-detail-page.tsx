"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Calendar, History, Mail, Pencil, Phone } from "lucide-react";
import {
  EmployeeStatus,
  type EmployeeDetail,
  type EmployeeDetailResponse,
  type EmployeeOptionsResponse,
  type ReportingLineItem,
} from "@hrms/shared";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StatusBadge } from "@/components/status-badge";
import { ErrorState, ForbiddenState, LoadingState, ModuleLockedState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { EmployeeSheet } from "../employee-sheet";
import { EmployeeDocumentsTab } from "../../documents/employee-documents-tab";
import { AuditTab } from "./audit-tab";
import { Dash, DetailList, DetailRow } from "./detail-list";
import { formatCalendarDate, initialsOf, tenureLabel, todayIn } from "./employee-format";
import { JobHistory } from "./job-history";
import { NoticeOverride } from "./notice-override";
import { AddDottedLineSheet, ChangeJobSheet, EndDottedLineSheet } from "./job-sheets";
import { DependentsSheet, EducationSheet, EmergencyContactsSheet } from "./list-sheets";
import { PersonalSheet } from "./personal-sheet";
import { EducationTab, FamilyTab, PersonalCard, StatutoryBankTab, type SectionEditor } from "./record-sections";
import { BankAccountSheet, StatutoryIdSheet } from "./statutory-bank-sheets";

type LoadFailure =
  | { kind: "not-found" }
  | { kind: "locked" }
  | { kind: "forbidden" }
  | { kind: "error"; message: string };

function describeFailure(err: unknown): LoadFailure {
  if (err instanceof ApiError && err.status === 404) return { kind: "not-found" };
  if (err instanceof ApiError && err.code === "MODULE_LOCKED") return { kind: "locked" };
  if (err instanceof ApiError && err.status === 403) return { kind: "forbidden" };
  return { kind: "error", message: err instanceof ApiError ? err.message : "Something went wrong. Try again." };
}

function BackLink({ toOwnWorkspace }: { toOwnWorkspace: boolean }) {
  return (
    <Link
      href={toOwnWorkspace ? "/employee" : "/core-hr/employees"}
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" /> {toOwnWorkspace ? "My workspace" : "Employees"}
    </Link>
  );
}

function EmployeeStatusBadge({ status }: { status: EmployeeStatus }) {
  return status === EmployeeStatus.Active ? (
    <StatusBadge status="active" label="Active" />
  ) : (
    <Badge variant="secondary">Exited</Badge>
  );
}

export function EmployeeDetailPage({
  employeeId,
  canBrowseDirectory,
  canSeeDocuments,
  timeZone,
}: {
  employeeId: string;
  /** The viewer can open other employees (a link to the manager, a way back to the list); false on their own record only. */
  canBrowseDirectory: boolean;
  /** The viewer holds `document:view` at some scope (spec 36). Which documents they see is the API's answer. */
  canSeeDocuments: boolean;
  timeZone: string;
}) {
  const [employee, setEmployee] = useState<EmployeeDetail | null>(null);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [options, setOptions] = useState<EmployeeOptionsResponse | null>(null);
  const [tab, setTab] = useState("overview");
  const [editingJob, setEditingJob] = useState(false);
  // Spec 35: recording a job change, or adding / ending a dotted-line manager.
  const [jobSheet, setJobSheet] = useState<
    { kind: "change" } | { kind: "addDotted" } | { kind: "endDotted"; line: ReportingLineItem } | null
  >(null);
  const [editor, setEditor] = useState<SectionEditor | null>(null);
  // Bumped after a save: refetches the record and the audit tab, which now has one more row.
  const [version, setVersion] = useState(0);
  // Bumped after a section save, whose response already is the new record: only the audit tab needs reading again.
  const [auditVersion, setAuditVersion] = useState(0);
  const canEditCore = employee?.canEdit.core ?? false;

  // Every setState below runs inside .then/.catch, never synchronously in the effect body.
  useEffect(() => {
    let ignore = false;

    apiClient<EmployeeDetailResponse>(`/api/core-hr/employees/${employeeId}`)
      .then((response) => {
        if (ignore) return;
        setEmployee(response.item);
        setFailure(null);
      })
      .catch((err) => {
        if (!ignore) setFailure(describeFailure(err));
      });

    return () => {
      ignore = true;
    };
  }, [employeeId, version]);

  useEffect(() => {
    if (!canEditCore) return;
    let ignore = false;

    apiClient<EmployeeOptionsResponse>("/api/core-hr/employees/options")
      .then((response) => {
        if (!ignore) setOptions(response);
      })
      // The employee request reports the real failure; the form's selects just stay empty.
      .catch(() => undefined);

    return () => {
      ignore = true;
    };
  }, [canEditCore, version]);

  const reload = useCallback(() => {
    setFailure(null);
    setVersion((current) => current + 1);
  }, []);

  // A section save answers with the record as the viewer may now see it; show that, and refresh the audit tab.
  const handleSectionSaved = useCallback((item: EmployeeDetail) => {
    setEmployee(item);
    setAuditVersion((current) => current + 1);
  }, []);

  const toOwnWorkspace = !canBrowseDirectory;

  // Another tenant's id, or a manager's non-report, lands here: Next's 404 page, never a 403.
  if (failure?.kind === "not-found") notFound();

  if (failure?.kind === "locked") {
    return (
      <div className="space-y-4 p-6">
        <BackLink toOwnWorkspace={toOwnWorkspace} />
        <ModuleLockedState />
      </div>
    );
  }
  if (failure?.kind === "forbidden") {
    return (
      <div className="space-y-4 p-6">
        <BackLink toOwnWorkspace={toOwnWorkspace} />
        <ForbiddenState variant="role" />
      </div>
    );
  }
  if (failure) {
    return (
      <div className="space-y-4 p-6">
        <BackLink toOwnWorkspace={toOwnWorkspace} />
        <ErrorState message={failure.message} onRetry={reload} />
      </div>
    );
  }
  if (!employee) {
    return (
      <div className="space-y-4 p-6">
        <BackLink toOwnWorkspace={toOwnWorkspace} />
        <LoadingState />
      </div>
    );
  }

  const joined = formatCalendarDate(employee.joinedAt);
  const subtitle = [employee.designation?.name, employee.department?.name].filter(Boolean).join(" · ");
  const today = todayIn(timeZone);
  const tenure = tenureLabel(employee.joinedAt, today, employee.status);

  // A tab exists only when the API sent what it shows (spec 34): no Statutory & Bank tab for a manager, not even hidden.
  const hasStatutoryBank = employee.statutoryIds !== undefined || employee.bankAccounts !== undefined;
  const hasFamily = employee.emergencyContacts !== undefined || employee.dependents !== undefined;
  const hasEducation = employee.education !== undefined;
  const closeEditor = () => setEditor(null);
  const closeJobSheet = () => setJobSheet(null);

  return (
    <div className="space-y-6 p-6">
      <BackLink toOwnWorkspace={toOwnWorkspace} />

      <Card>
        <CardContent className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-4">
            <Avatar size="lg" className="size-14">
              <AvatarFallback className="text-base font-medium">{initialsOf(employee.name)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-semibold wrap-break-word">{employee.name}</h1>
                <EmployeeStatusBadge status={employee.status} />
              </div>
              <p className="text-sm text-muted-foreground">
                {subtitle && <>{subtitle} · </>}
                <span className="font-mono">{employee.code}</span>
              </p>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <span className="inline-flex min-w-0 items-center gap-1.5 break-all">
                  <Mail className="size-4 shrink-0" /> {employee.email ?? "No email"}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Phone className="size-4" /> {employee.phone ?? "No mobile"}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="size-4" /> Joined {joined}
                </span>
              </div>
              {employee.isSelf && !canEditCore && (
                <p className="mt-2 text-xs text-muted-foreground">This is your record. To change something, ask HR.</p>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <Tabs value={tab} onValueChange={(next) => setTab(String(next))}>
        <div className="overflow-x-auto">
          <TabsList variant="line">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="job">Job</TabsTrigger>
            {hasStatutoryBank && <TabsTrigger value="statutory-bank">Statutory &amp; Bank</TabsTrigger>}
            {hasFamily && <TabsTrigger value="family">Family</TabsTrigger>}
            {hasEducation && <TabsTrigger value="education">Education</TabsTrigger>}
            {canSeeDocuments && <TabsTrigger value="documents">Documents</TabsTrigger>}
            {!employee.isSelf || canBrowseDirectory ? <TabsTrigger value="audit">Audit</TabsTrigger> : null}
          </TabsList>
        </div>

        <TabsContent value="overview" className="pt-2">
          <div className="grid gap-4 md:grid-cols-2">
            <PersonalCard employee={employee} onEdit={setEditor} />
            <Card>
              <CardHeader>
                <CardTitle>Reporting &amp; tenure</CardTitle>
              </CardHeader>
              <CardContent>
                <DetailList>
                  <DetailRow label="Reporting manager">
                    {employee.manager?.organizationOwner ? (
                      // Decision OWN-9: the owner is the reporting authority but not an employee — no profile to link to.
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <span className="font-medium">{employee.manager.name}</span>
                        <Badge variant="secondary">Organization owner</Badge>
                      </span>
                    ) : employee.manager ? (
                      // Only people who can open any employee get a link; a manager's own manager is outside their reports.
                      canEditCore ? (
                        <Link href={`/core-hr/employees/${employee.manager.id}`} className="font-medium hover:underline">
                          {employee.manager.name}
                        </Link>
                      ) : (
                        employee.manager.name
                      )
                    ) : (
                      <Dash />
                    )}
                  </DetailRow>
                  <DetailRow label="Joined">{joined}</DetailRow>
                  <DetailRow label="Tenure">{tenure === "—" ? <Dash /> : tenure}</DetailRow>
                </DetailList>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="job" className="space-y-4 pt-2">
          {/* Own job and contract terms are never editable from one's own profile (the API refuses them too). */}
          <NoticeOverride employeeId={employee.id} editable={employee.canEdit.notice && !employee.isSelf} isSelf={employee.isSelf} />
          <Card>
            <CardHeader>
              <CardTitle>Job</CardTitle>
              {canEditCore && !employee.isSelf && (
                <CardAction className="flex flex-wrap justify-end gap-2">
                  <Button size="sm" onClick={() => setJobSheet({ kind: "change" })}>
                    <History /> Change job details
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setEditingJob(true)}>
                    <Pencil /> Edit
                  </Button>
                </CardAction>
              )}
            </CardHeader>
            <CardContent>
              <DetailList>
                <DetailRow label="Department">{employee.department?.name ?? <Dash />}</DetailRow>
                <DetailRow label="Designation">{employee.designation?.name ?? <Dash />}</DetailRow>
                <DetailRow label="Legal entity">{employee.legalEntity.name}</DetailRow>
                <DetailRow label="Branch">{employee.branch?.name ?? <Dash />}</DetailRow>
                <DetailRow label="Cost centre">
                  {employee.costCentre ? (
                    <>
                      <span className="font-mono">{employee.costCentre.code}</span> · {employee.costCentre.name}
                    </>
                  ) : (
                    <Dash />
                  )}
                </DetailRow>
                <DetailRow label="Employee code">
                  <span className="font-mono">{employee.code}</span>
                </DetailRow>
                <DetailRow label="Joined">{joined}</DetailRow>
                <DetailRow label="Status">
                  <EmployeeStatusBadge status={employee.status} />
                </DetailRow>
              </DetailList>
            </CardContent>
          </Card>
          {/* Mounted only while selected, so opening the tab always reads the current history. */}
          {tab === "job" && (
            <JobHistory
              employeeId={employee.id}
              timeZone={timeZone}
              today={today}
              reloadKey={version + auditVersion}
              canEdit={canEditCore && !employee.isSelf}
              onAddDotted={() => setJobSheet({ kind: "addDotted" })}
              onEndDotted={(line) => setJobSheet({ kind: "endDotted", line })}
            />
          )}
        </TabsContent>

        {hasStatutoryBank && (
          <TabsContent value="statutory-bank" className="pt-2">
            <StatutoryBankTab employee={employee} onEdit={setEditor} />
          </TabsContent>
        )}
        {hasFamily && (
          <TabsContent value="family" className="pt-2">
            <FamilyTab employee={employee} onEdit={setEditor} />
          </TabsContent>
        )}
        {hasEducation && (
          <TabsContent value="education" className="pt-2">
            <EducationTab employee={employee} onEdit={setEditor} />
          </TabsContent>
        )}

        {canSeeDocuments && (
          <TabsContent value="documents" className="pt-2">
            {/* Mounted only while selected, so opening the tab always reads the current list. */}
            {tab === "documents" && <EmployeeDocumentsTab employeeId={employee.id} timeZone={timeZone} today={today} />}
          </TabsContent>
        )}

        <TabsContent value="audit" className="pt-2">
          {/* Mounted only while selected, so opening the tab always reads the current trail. */}
          {tab === "audit" && <AuditTab employeeId={employee.id} timeZone={timeZone} reloadKey={version + auditVersion} />}
        </TabsContent>
      </Tabs>

      {editingJob && (
        <EmployeeSheet employee={employee} options={options} onClose={() => setEditingJob(false)} onSaved={reload} />
      )}
      {jobSheet?.kind === "change" && (
        <ChangeJobSheet employee={employee} options={options} today={today} onClose={closeJobSheet} onSaved={reload} />
      )}
      {jobSheet?.kind === "addDotted" && (
        <AddDottedLineSheet employeeId={employee.id} today={today} onClose={closeJobSheet} onSaved={reload} />
      )}
      {jobSheet?.kind === "endDotted" && (
        <EndDottedLineSheet employeeId={employee.id} line={jobSheet.line} today={today} onClose={closeJobSheet} onSaved={reload} />
      )}
      {editor?.kind === "personal" && employee.personal && employee.canEdit.personal && (
        <PersonalSheet employeeId={employee.id} personal={employee.personal} mobile={employee.phone} onClose={closeEditor} onSaved={handleSectionSaved} />
      )}
      {editor?.kind === "education" && (
        <EducationSheet employeeId={employee.id} items={employee.education ?? []} onClose={closeEditor} onSaved={handleSectionSaved} />
      )}
      {editor?.kind === "emergencyContacts" && (
        <EmergencyContactsSheet employeeId={employee.id} items={employee.emergencyContacts ?? []} onClose={closeEditor} onSaved={handleSectionSaved} />
      )}
      {editor?.kind === "dependents" && (
        <DependentsSheet employeeId={employee.id} items={employee.dependents ?? []} onClose={closeEditor} onSaved={handleSectionSaved} />
      )}
      {editor?.kind === "bank" && (
        <BankAccountSheet employeeId={employee.id} account={editor.account} onClose={closeEditor} onSaved={handleSectionSaved} />
      )}
      {editor?.kind === "statutory" && (
        <StatutoryIdSheet
          employeeId={employee.id}
          type={editor.type}
          current={employee.statutoryIds?.find((item) => item.type === editor.type) ?? null}
          onClose={closeEditor}
          onSaved={handleSectionSaved}
        />
      )}
    </div>
  );
}
