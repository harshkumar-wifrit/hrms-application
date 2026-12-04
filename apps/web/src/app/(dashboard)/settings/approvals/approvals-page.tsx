"use client";

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  APPROVAL_CHAIN_MAX_STEPS,
  APPROVAL_CONDITION_OPS,
  APPROVAL_SLA_MAX_HOURS,
  APPROVAL_STEP_KINDS,
  approvalChainDraftSchema,
  approvalChainStepSchema,
  approvalChainStepsSchema,
  type ApprovalChainPreviewResponse,
  type ApprovalChainStep,
  type ApprovalStepKind,
} from "@hrms/shared";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { apiClient, ApiError } from "@/lib/api-client";
import { FailureView } from "../failure-view";
import { formatDay } from "../policy-format";
import { useApiResource } from "../use-api-resource";
import {
  APPROVER_OPTIONS,
  CUSTOM_APPROVER,
  applyApproverOption,
  approverLabel,
  approverOptionId,
  canPublishNow,
  defaultNewStep,
  describeCondition,
  describeSequence,
  describeStep,
  formatSla,
  groupProblems,
  moveStep,
  publishBlockedReason,
  requestTypeTitle,
  resignationRuleProblem,
  STEP_KIND_LABEL,
} from "./chain-format";

type TypeItem = {
  requestType: string;
  label: string;
  inForce: { version: number; effectiveFrom: string; stepCount: number } | null;
  hasDraft: boolean;
  draftCreatedAt: string | null;
  retiredVersions: number;
};
type TypeList = { items: TypeItem[] };
type Version = {
  id: string;
  version: number;
  status: string;
  effectiveFrom: string;
  steps: ApprovalChainStep[];
  /** Feature 47: a department version with no steps — the department follows the company default from its date. */
  useCompanyDefault?: boolean;
  changeReason: string;
  createdAt: string;
};
type DepartmentScope = { id: string; name: string; usesCompanyDefault: boolean; version: number | null; hasDraft: boolean };
type ChainDetail = {
  requestType: string;
  label: string;
  /** For a department scope: its own override in force, or null while it follows the company default. */
  inForce: { id: string; version: number; effectiveFrom: string; steps: ApprovalChainStep[] } | null;
  draft: { id: string; version: number; steps: ApprovalChainStep[]; useCompanyDefault?: boolean; changeReason: string } | null;
  versions: Version[];
  warnings: Array<{ code: string; severity: string; stepIndex: number | null; message: string }>;
  /** Feature 47, resignation only. */
  scope?: { departmentId: string | null; departmentName: string | null; usesCompanyDefault: boolean };
  companyDefault?: { id: string; version: number; effectiveFrom: string; steps: ApprovalChainStep[] } | null;
  departments?: DepartmentScope[];
};
/** Which scope the screen shows: the company default (null) or one department. */
type Scope = { departmentId: string | null; departmentName: string | null };
const COMPANY_DEFAULT: Scope = { departmentId: null, departmentName: null };
const scopeBody = (scope: Scope) => (scope.departmentId ? { departmentId: scope.departmentId } : {});
type Person = { id: string; name: string; code?: string };
type Sample = { id: string; name: string };
type Payload = Array<{ key: string; value: string }>;

const SELECT_CLASS =
  "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30";

const today = () => new Date().toISOString().slice(0, 10);
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Something went wrong. Try again.");
const payloadObject = (rows: Payload): Record<string, string> =>
  Object.fromEntries(rows.filter((row) => row.key.trim()).map((row) => [row.key.trim(), row.value]));
const stepCount = (count: number) => `${count} ${count === 1 ? "step" : "steps"}`;

/**
 * Settings → Approval chains (spec 39), opened from the Policies tab's Approval chains cards. `initialType` (from `?type=`)
 * opens that request type when it is configurable; anything else opens the first one. The chosen type is written back to
 * the URL so a refresh keeps it, and leaving a type with unsaved edits asks first.
 */
export function ApprovalsPage({ initialType }: { initialType?: string }) {
  const types = useApiResource<TypeList>("/api/approvals/chains");
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);

  // A browser refresh or tab close with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (types.failure) return <FailureView failure={types.failure} onRetry={types.reload} />;
  if (!types.data) return <LoadingState />;
  if (types.data.items.length === 0) {
    return <EmptyState title="No request types can be configured yet" description="A request type appears here once a module that sends requests for approval is switched on." />;
  }

  const known = (requestType: string | null | undefined) => types.data!.items.some((item) => item.requestType === requestType);
  const current = known(selected) ? selected! : known(initialType) ? initialType! : types.data.items[0]!.requestType;

  const choose = (requestType: string) => {
    setSelected(requestType);
    setDirty(false);
    setPendingSwitch(null);
    window.history.replaceState(null, "", `/settings/approvals?type=${encodeURIComponent(requestType)}`);
  };
  const requestSwitch = (requestType: string) => {
    if (requestType === current) return;
    if (dirty) setPendingSwitch(requestType);
    else choose(requestType);
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
      <nav aria-label="Request types" className="flex flex-col gap-1">
        {types.data.items.map((item) => (
          <button
            key={item.requestType}
            type="button"
            onClick={() => requestSwitch(item.requestType)}
            aria-current={item.requestType === current ? "true" : undefined}
            className={`flex items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${
              item.requestType === current ? "bg-accent font-medium" : "hover:bg-muted"
            }`}
          >
            <span>{requestTypeTitle(item.requestType, item.label)}</span>
            {item.hasDraft && <Badge variant="outline">Draft</Badge>}
          </button>
        ))}
      </nav>
      <ChainDetailView key={current} requestType={current} serverLabel={types.data.items.find((item) => item.requestType === current)?.label} onChanged={types.reload} onDirtyChange={setDirty} />

      <AlertDialog open={pendingSwitch !== null} onOpenChange={(open) => !open && setPendingSwitch(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>
              Your changes to {requestTypeTitle(current)} are not saved. Leaving discards them; anything already saved as a draft stays.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <Button variant="destructive" onClick={() => pendingSwitch && choose(pendingSwitch)}>
              Discard changes
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ChainDetailView({
  requestType,
  serverLabel,
  onChanged,
  onDirtyChange,
}: {
  requestType: string;
  serverLabel?: string;
  onChanged: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  // Feature 47: resignation can be set per department. Picking a department reads its scope only — it never creates a draft.
  const [scope, setScope] = useState<Scope>(COMPANY_DEFAULT);
  const detail = useApiResource<ChainDetail>(
    `/api/approvals/chains/${requestType}${scope.departmentId ? `?departmentId=${encodeURIComponent(scope.departmentId)}` : ""}`,
  );
  const [mode, setMode] = useState<"view" | "edit">("view");
  const [showHistory, setShowHistory] = useState(false);
  const [confirmDefault, setConfirmDefault] = useState(false);
  const [previewDefault, setPreviewDefault] = useState(false);
  // The sample request is shared by the route check, the publish and the restores, so it lives here.
  const [sample, setSample] = useState<Sample | null>(null);
  const [payload, setPayload] = useState<Payload>([]);
  if (detail.failure) return <FailureView failure={detail.failure} onRetry={detail.reload} />;
  if (!detail.data) return <LoadingState />;
  const data = detail.data;
  // While a new scope loads, the previous one's data is still on screen; show loading instead of mixing them up.
  const loadingScope = data.scope !== undefined && data.scope.departmentId !== scope.departmentId;
  const title = requestTypeTitle(requestType, serverLabel ?? data.label);
  const scopedTitle = scope.departmentName ? `${title} — ${scope.departmentName}` : title;
  // A department that follows the company default starts customizing from the company default's steps.
  const draftSteps = data.draft && !data.draft.useCompanyDefault ? data.draft.steps : null;
  const starting = draftSteps ?? data.inForce?.steps ?? data.companyDefault?.steps ?? [];
  const nextVersion = data.draft?.version ?? Math.max(0, ...data.versions.map((version) => version.version)) + 1;
  const chooseScope = (next: Scope) => {
    setScope(next);
    setShowHistory(false);
    setPreviewDefault(false);
  };
  const reload = () => {
    detail.reload();
    onChanged();
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {data.departments && mode === "view" && (
        <ScopeSelector departments={data.departments} scope={scope} onChange={chooseScope} />
      )}
      {loadingScope ? (
        <LoadingState />
      ) : (
        <>
      {data.warnings.length > 0 && (
        <Card className="border-warning/40 bg-warning/10 p-4 text-sm">
          <p className="font-medium">The workflow in force needs attention</p>
          <ul className="mt-1 list-disc pl-5">
            {data.warnings.map((warning) => (
              <li key={`${warning.code}-${warning.stepIndex}`}>{warning.message}</li>
            ))}
          </ul>
        </Card>
      )}

      {mode === "view" ? (
        <WorkflowSummary
          title={scopedTitle}
          data={data}
          scope={scope}
          showHistory={showHistory}
          onEdit={() => setMode("edit")}
          onToggleHistory={() => setShowHistory((value) => !value)}
          onUseCompanyDefault={() => setConfirmDefault(true)}
          onPreviewDefault={() => setPreviewDefault((value) => !value)}
          previewingDefault={previewDefault}
        />
      ) : (
        <WorkflowEditor
          key={JSON.stringify(starting) + (data.draft?.id ?? "") + (scope.departmentId ?? "")}
          requestType={requestType}
          title={scopedTitle}
          scope={scope}
          startingSteps={starting}
          startingReason={draftSteps ? (data.draft?.changeReason ?? "") : ""}
          hasDraft={draftSteps !== null}
          nextVersion={nextVersion}
          sample={sample}
          onSample={setSample}
          payload={payload}
          onPayload={setPayload}
          onChanged={reload}
          onDirtyChange={onDirtyChange}
          onDone={() => setMode("view")}
          onShowHistory={() => {
            setShowHistory(true);
            setMode("view");
          }}
        />
      )}

      {previewDefault && mode === "view" && (data.inForce || data.companyDefault) && (
        <DefaultPreview
          requestType={requestType}
          scope={scope}
          // The steps the server previews (its draft first, else what the scope follows today), for their plain labels.
          steps={(data.draft ? (data.draft.useCompanyDefault ? data.companyDefault?.steps : data.draft.steps) : (data.inForce?.steps ?? data.companyDefault?.steps)) ?? null}
          sample={sample}
          onSample={setSample}
        />
      )}

      {showHistory && mode === "view" && (
        <section aria-labelledby="versions-heading" className="flex flex-col gap-3">
          <h3 id="versions-heading" className="font-medium">
            Version history
          </h3>
          {data.versions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No version has been published yet.</p>
          ) : (
            <>
              {!sample && (
                <div className="max-w-md">
                  <PersonPicker value={sample} onChange={setSample} label="Employee to check a restore against" />
                </div>
              )}
              <ul className="flex flex-col gap-2">
                {data.versions.map((version) => (
                  <VersionRow
                    key={version.id}
                    requestType={requestType}
                    scope={scope}
                    version={version}
                    inForceVersion={data.inForce?.version ?? null}
                    sample={sample}
                    payload={payload}
                    onChanged={reload}
                  />
                ))}
              </ul>
            </>
          )}
        </section>
      )}
        </>
      )}

      {confirmDefault && scope.departmentId && (
        <UseCompanyDefaultDialog
          requestType={requestType}
          scope={scope}
          companyDefault={data.companyDefault ?? null}
          sample={sample}
          onSample={setSample}
          onClose={() => setConfirmDefault(false)}
          onDone={() => {
            setConfirmDefault(false);
            reload();
          }}
        />
      )}
    </div>
  );
}

/**
 * Feature 47: Company Default or one of this tenant's departments (the API lists only its own). Changing it loads that
 * scope's workflow; it never creates a draft.
 */
function ScopeSelector({ departments, scope, onChange }: { departments: DepartmentScope[]; scope: Scope; onChange: (scope: Scope) => void }) {
  return (
    <label className="flex max-w-md flex-col gap-1 text-sm">
      <span className="font-medium">Workflow scope</span>
      <select
        aria-label="Workflow scope"
        value={scope.departmentId ?? ""}
        onChange={(event) => {
          const department = departments.find((item) => item.id === event.target.value);
          onChange(department ? { departmentId: department.id, departmentName: department.name } : COMPANY_DEFAULT);
        }}
        className={SELECT_CLASS}
      >
        <option value="">Company Default</option>
        {departments.length > 0 && (
          <optgroup label="Departments">
            {departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
                {department.usesCompanyDefault ? " (company default)" : " (custom)"}
                {department.hasDraft ? " · draft" : ""}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      <span className="text-xs text-muted-foreground">
        Departments without their own workflow — including new ones — automatically follow the company default.
      </span>
    </label>
  );
}

/** One read-only list of steps, in plain words. */
function StepList({ steps }: { steps: ApprovalChainStep[] }) {
  return (
    <Card className="gap-0 py-0">
      <ol aria-label="Approval sequence" className="divide-y">
        {steps.map((step, index) => (
          <li key={index} className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm">
            <div className="min-w-0">
              <p className="font-medium">
                Step {index + 1} · {approverLabel(step)}
              </p>
              {describeCondition(step) && <p className="text-xs text-muted-foreground">Applies {describeCondition(step)}</p>}
            </div>
            <span className="text-muted-foreground">{formatSla(step.slaHours) ? `Time limit: ${formatSla(step.slaHours)}` : "No time limit"}</span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** The default view: what is in force, in plain words, with Edit and History. No technical fields. */
function WorkflowSummary({
  title,
  data,
  scope,
  showHistory,
  onEdit,
  onToggleHistory,
  onUseCompanyDefault,
  onPreviewDefault,
  previewingDefault,
}: {
  title: string;
  data: ChainDetail;
  scope: Scope;
  showHistory: boolean;
  onEdit: () => void;
  onToggleHistory: () => void;
  onUseCompanyDefault: () => void;
  onPreviewDefault: () => void;
  previewingDefault: boolean;
}) {
  const inForce = data.inForce;
  if (scope.departmentId) return <DepartmentSummary title={title} data={data} scope={scope} showHistory={showHistory} onEdit={onEdit} onToggleHistory={onToggleHistory} onUseCompanyDefault={onUseCompanyDefault} onPreviewDefault={onPreviewDefault} previewingDefault={previewingDefault} />;
  return (
    <section aria-labelledby="workflow-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="workflow-heading" className="text-lg font-semibold">
              {title}
            </h2>
            {inForce ? <StatusBadge status="active" label="Active" /> : <Badge variant="outline">Not configured</Badge>}
            {data.draft && <Badge variant="outline">Draft waiting</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {inForce
              ? `Version ${inForce.version} · ${stepCount(inForce.steps.length)} · in force since ${formatDay(inForce.effectiveFrom)}`
              : "Configure and publish an approval workflow. Requests of this type cannot be submitted until one is published."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={onEdit}>{data.draft ? "Continue editing draft" : "Edit workflow"}</Button>
          {inForce && (
            <Button variant="outline" onClick={onPreviewDefault} aria-expanded={previewingDefault}>
              {previewingDefault ? "Hide preview" : "Preview"}
            </Button>
          )}
          <Button variant="outline" onClick={onToggleHistory} aria-expanded={showHistory}>
            {showHistory ? "Hide history" : "View history"}
          </Button>
        </div>
      </div>

      {inForce && <StepList steps={inForce.steps} />}

      {data.draft && (
        <p className="text-sm text-muted-foreground">
          A draft ({stepCount(data.draft.steps.length)}) is saved but not published. Nothing changes for requests until it is published.
        </p>
      )}
    </section>
  );
}

/** Feature 47: one department — following the company default, or with its own workflow. */
function DepartmentSummary({
  title,
  data,
  scope,
  showHistory,
  onEdit,
  onToggleHistory,
  onUseCompanyDefault,
  onPreviewDefault,
  previewingDefault,
}: {
  title: string;
  data: ChainDetail;
  scope: Scope;
  showHistory: boolean;
  onEdit: () => void;
  onToggleHistory: () => void;
  onUseCompanyDefault: () => void;
  onPreviewDefault: () => void;
  previewingDefault: boolean;
}) {
  const custom = data.inForce;
  const followsDefault = data.scope?.usesCompanyDefault ?? !custom;
  const companyDefault = data.companyDefault ?? null;
  const draftIsCustom = data.draft !== null && !data.draft.useCompanyDefault;
  return (
    <section aria-labelledby="workflow-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="workflow-heading" className="text-lg font-semibold">
              {title}
            </h2>
            {followsDefault ? <Badge variant="outline">Using Company Default</Badge> : <StatusBadge status="active" label="Custom Workflow Active" />}
            {data.draft && <Badge variant="outline">Draft waiting</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {followsDefault
              ? companyDefault
                ? `This department automatically follows the company's published default resignation approval workflow (version ${companyDefault.version}).`
                : "This department follows the company default, but no company default is published yet."
              : `Version ${custom!.version} · ${stepCount(custom!.steps.length)} · in force since ${formatDay(custom!.effectiveFrom)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {followsDefault ? (
            <>
              <Button onClick={onEdit}>{draftIsCustom ? "Continue editing draft" : `Customize for ${scope.departmentName}`}</Button>
              {companyDefault && (
                <Button variant="outline" onClick={onPreviewDefault} aria-expanded={previewingDefault}>
                  {previewingDefault ? "Hide preview" : "Preview Default Workflow"}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button onClick={onEdit}>{draftIsCustom ? "Continue editing draft" : "Edit workflow"}</Button>
              <Button variant="outline" onClick={onPreviewDefault} aria-expanded={previewingDefault}>
                {previewingDefault ? "Hide preview" : "Preview"}
              </Button>
              <Button variant="outline" onClick={onUseCompanyDefault}>
                Use Company Default
              </Button>
            </>
          )}
          {data.versions.length > 0 && (
            <Button variant="outline" onClick={onToggleHistory} aria-expanded={showHistory}>
              {showHistory ? "Hide history" : "View history"}
            </Button>
          )}
        </div>
      </div>

      {followsDefault ? companyDefault && <StepList steps={companyDefault.steps} /> : <StepList steps={custom!.steps} />}

      {data.draft && (
        <p className="text-sm text-muted-foreground">
          {data.draft.useCompanyDefault
            ? "A draft to return this department to the company default is saved but not published."
            : `A draft (${stepCount(data.draft.steps.length)}) is saved but not published.`}{" "}
          Nothing changes for requests until it is published.
        </p>
      )}
    </section>
  );
}

/**
 * Feature 47: the real route an employee's request would take today under this scope — the company default, a
 * department's own workflow, or the company default a department inherits (a saved draft is previewed and labelled as
 * such). Reads only.
 */
function DefaultPreview({
  requestType,
  scope,
  steps,
  sample,
  onSample,
}: {
  requestType: string;
  scope: Scope;
  steps: ApprovalChainStep[] | null;
  sample: Sample | null;
  onSample: (person: Sample | null) => void;
}) {
  const [preview, setPreview] = useState<ApprovalChainPreviewResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!sample) return;
    setBusy(true);
    setError(null);
    try {
      setPreview(
        await apiClient<ApprovalChainPreviewResponse>(`/api/approvals/chains/${requestType}/preview`, {
          method: "POST",
          body: { requesterEmployeeId: sample.id, payload: {}, ...scopeBody(scope) },
        }),
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="default-preview-heading" className="flex flex-col gap-3 border-t pt-4">
      <h3 id="default-preview-heading" className="font-medium">
        {scope.departmentName ? `Preview for an employee in ${scope.departmentName}` : "Preview for an employee"}
      </h3>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full max-w-md">
          <PersonPicker value={sample} onChange={onSample} label="Employee" />
        </div>
        <Button type="button" variant="outline" disabled={busy || !sample} onClick={run}>
          Preview
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {preview && <PreviewResult preview={preview} steps={steps} edited={false} canPublish={null} />}
    </section>
  );
}

/** The resolved route of one preview: who approves each step, then every problem. */
function PreviewResult({
  preview,
  steps,
  edited,
  canPublish,
}: {
  preview: ApprovalChainPreviewResponse;
  /** The editor's steps, for their labels; null for a read-only preview. */
  steps: ApprovalChainStep[] | null;
  edited: boolean;
  /** Null hides the publish badge (a read-only preview). */
  canPublish: boolean | null;
}) {
  const grouped = groupProblems(preview.problems);
  const configuration = preview.scope
    ? preview.scope.departmentId === null
      ? "Company default workflow"
      : preview.scope.usesCompanyDefault
        ? `${preview.scope.departmentName} follows the company default workflow`
        : `${preview.scope.departmentName} custom workflow`
    : null;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">
            {preview.requester.name} submits the request
            {edited && <span className="ml-2 text-xs font-normal text-muted-foreground">(out of date: preview again)</span>}
          </p>
          {configuration && (
            <p className="text-xs text-muted-foreground">
              Applicable configuration: {configuration} ({preview.source === "draft" ? "unpublished draft" : "in force today"})
            </p>
          )}
        </div>
        {canPublish !== null && <Badge variant={canPublish ? "outline" : "destructive"}>{canPublish ? "Ready to publish" : "Can't publish yet"}</Badge>}
      </div>
      <ol className="flex flex-col gap-1 text-sm">
        {preview.steps.map((item) => (
          <li key={item.stepIndex}>
            {item.skipped ? (
              <span className="text-muted-foreground">{item.stepIndex + 1}. Skipped: its condition does not apply to this request.</span>
            ) : (
              <span>
                {item.stepIndex + 1}. {steps?.[item.stepIndex] ? approverLabel(steps[item.stepIndex]!) : STEP_KIND_LABEL[item.kind as ApprovalStepKind]}:{" "}
                <span className="font-medium">{item.approver ? item.approver.name : "nobody found"}</span>
              </span>
            )}
          </li>
        ))}
        <li>{preview.steps.length + 1}. Request is completed.</li>
      </ol>
      {grouped.blocking.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-destructive">
          {grouped.blocking.map((entry) => (
            <li key={entry.message}>{entry.message}</li>
          ))}
        </ul>
      )}
      {grouped.warnings.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-muted-foreground">
          {grouped.warnings.map((entry) => (
            <li key={entry.message}>{entry.message}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/**
 * Feature 47: returns a department to the company default from a chosen date — saved as a draft and published as a new
 * version of the department's history (nothing is deleted; it can be restored later). Checked against an employee first.
 */
function UseCompanyDefaultDialog({
  requestType,
  scope,
  companyDefault,
  sample,
  onSample,
  onClose,
  onDone,
}: {
  requestType: string;
  scope: Scope;
  companyDefault: ChainDetail["companyDefault"] | null;
  sample: Sample | null;
  onSample: (person: Sample | null) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!sample) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient(`/api/approvals/chains/${requestType}/draft`, {
        method: "POST",
        body: { useCompanyDefault: true, changeReason: reason.trim(), ...scopeBody(scope) },
      });
      const result = await apiClient<{ chain: { version: number; effectiveFrom: string } }>(`/api/approvals/chains/${requestType}/publish`, {
        method: "POST",
        body: { effectiveFrom, requesterEmployeeId: sample.id, payload: {}, ...scopeBody(scope) },
      });
      toast.success(`${scope.departmentName} will use the company default`, {
        description: `From ${formatDay(result.chain.effectiveFrom)} (version ${result.chain.version}). Requests already in progress keep their original workflow.`,
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Use the company default for {scope.departmentName}?</AlertDialogTitle>
          <AlertDialogDescription>
            New {scope.departmentName} resignation requests from the date below follow the company default workflow
            {companyDefault ? ` (version ${companyDefault.version})` : ""}. Requests already in progress keep their original workflow, and this
            department&apos;s custom versions stay in its history.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {companyDefault && (
          <ol className="flex flex-col gap-1 text-sm">
            {describeSequence(companyDefault.steps).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        )}
        <div className="flex flex-col gap-3">
          <PersonPicker value={sample} onChange={onSample} label="Employee to check the route against" />
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Note about this change</span>
            <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={1000} placeholder="e.g. IT no longer needs its own approval step" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Effective from</span>
            <Input type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} className="w-44" />
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button onClick={submit} disabled={busy || !sample || reason.trim().length === 0}>
            Use Company Default
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function WorkflowEditor({
  requestType,
  title,
  scope,
  startingSteps,
  startingReason,
  hasDraft,
  nextVersion,
  sample,
  onSample,
  payload,
  onPayload,
  onChanged,
  onDirtyChange,
  onDone,
  onShowHistory,
}: {
  requestType: string;
  title: string;
  scope: Scope;
  startingSteps: ApprovalChainStep[];
  startingReason: string;
  hasDraft: boolean;
  nextVersion: number;
  sample: Sample | null;
  onSample: (person: Sample | null) => void;
  payload: Payload;
  onPayload: (rows: Payload) => void;
  onChanged: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
  onShowHistory: () => void;
}) {
  const startingKey = JSON.stringify({ steps: startingSteps, reason: startingReason });
  const [steps, setSteps] = useState<ApprovalChainStep[]>(startingSteps.length > 0 ? startingSteps : [defaultNewStep([])]);
  const [reason, setReason] = useState(startingReason);
  // What the server holds as the draft (null: no draft saved yet), so publish knows whether a save is still needed.
  const [savedKey, setSavedKey] = useState<string | null>(hasDraft ? startingKey : null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [preview, setPreview] = useState<ApprovalChainPreviewResponse | null>(null);
  const [previewedKey, setPreviewedKey] = useState<string | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const currentKey = JSON.stringify({ steps, reason });
  const stepsKey = JSON.stringify(steps);
  const dirty = currentKey !== (savedKey ?? startingKey);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const edit = (next: ApprovalChainStep[]) => {
    setSteps(next);
    setError(null);
  };
  const edited = previewedKey !== stepsKey || currentKey !== savedKey;
  const rule = resignationRuleProblem(requestType, steps);
  const canPublish = canPublishNow(preview, edited) && rule === null;
  const blocked = rule ?? publishBlockedReason(preview, edited);
  const structural = approvalChainStepsSchema.safeParse(steps);
  const needsAdvanced = steps.some((step) => approverOptionId(step) === CUSTOM_APPROVER || step.condition !== undefined);

  /** The server previews and publishes what is SAVED, so an unsaved edit is saved first. */
  const saveDraft = async (): Promise<boolean> => {
    const parsed = approvalChainDraftSchema.safeParse({ steps, changeReason: reason });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError(issue?.path[0] === "changeReason" ? `Note about this change: ${issue.message}` : (issue?.message ?? "Check the workflow"));
      return false;
    }
    await apiClient(`/api/approvals/chains/${requestType}/draft`, { method: "POST", body: { ...parsed.data, ...scopeBody(scope) } });
    setSavedKey(currentKey);
    return true;
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const doSave = () =>
    run(async () => {
      if (await saveDraft()) {
        toast.success("Draft saved", { description: "Nothing changes for requests until you publish." });
        onChanged();
      }
    });

  const doPreview = () =>
    run(async () => {
      if (!sample) throw new ApiError(400, "VALIDATION_ERROR", "Choose an employee to check the route for.");
      if (!(await saveDraft())) return;
      const result = await apiClient<ApprovalChainPreviewResponse>(`/api/approvals/chains/${requestType}/preview`, {
        method: "POST",
        body: { requesterEmployeeId: sample.id, payload: payloadObject(payload), ...scopeBody(scope) },
      });
      setPreview(result);
      setPreviewedKey(stepsKey);
    });

  const doPublish = () =>
    run(async () => {
      setConfirmPublish(false);
      if (!sample) throw new ApiError(400, "VALIDATION_ERROR", "Choose an employee to check the route for.");
      const result = await apiClient<{ chain: { version: number; effectiveFrom: string }; warnings: Array<{ message: string }> }>(
        `/api/approvals/chains/${requestType}/publish`,
        { method: "POST", body: { effectiveFrom, requesterEmployeeId: sample.id, payload: payloadObject(payload), ...scopeBody(scope) } },
      );
      toast.success(`Version ${result.chain.version} published`, {
        description: `In force from ${formatDay(result.chain.effectiveFrom)}. Requests already in progress keep their original workflow.${
          result.warnings.length > 0 ? ` ${result.warnings.map((warning) => warning.message).join(" ")}` : ""
        }`,
      });
      setPreview(null);
      onDirtyChange(false);
      onDone();
      onChanged();
    });

  const leave = () => {
    if (dirty) setConfirmLeave(true);
    else onDone();
  };

  return (
    <section aria-labelledby="editor-heading" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id="editor-heading" className="text-lg font-semibold">
            Edit {title}
          </h2>
          <p className="text-sm text-muted-foreground">
            {hasDraft
              ? `Editing the saved draft (version ${nextVersion}).`
              : scope.departmentId
                ? `Starts from the workflow ${scope.departmentName} follows today. Only ${scope.departmentName} is affected.`
                : "Starts from the workflow in force."}{" "}
            Choose who approves each step, in order.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={onShowHistory} disabled={dirty} title={dirty ? "Save or discard your changes first" : undefined}>
            View history
          </Button>
          <Button variant="ghost" onClick={leave}>
            Close editor
          </Button>
        </div>
      </div>

      {needsAdvanced && (
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          Some steps use advanced settings (a condition, a named person or a custom role). They are kept exactly as they are; open Advanced settings to
          see or change them.
        </p>
      )}

      <ol className="flex flex-col gap-3" aria-label="Approval steps">
        {steps.map((step, index) => (
          <StepCard
            key={index}
            index={index}
            step={step}
            last={index === steps.length - 1}
            showAdvanced={showAdvanced}
            onChange={(next) => edit(steps.map((item, at) => (at === index ? next : item)))}
            onMove={(delta) => edit(moveStep(steps, index, delta))}
            onRemove={() => edit(steps.filter((_, at) => at !== index))}
          />
        ))}
      </ol>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" disabled={steps.length >= APPROVAL_CHAIN_MAX_STEPS} onClick={() => edit([...steps, defaultNewStep(steps)])}>
          <Plus className="size-4" />
          Add step
        </Button>
        {steps.length === 0 && <span className="text-sm text-destructive">Add at least one step.</span>}
        <Button type="button" variant="ghost" size="sm" onClick={() => setShowAdvanced((value) => !value)} aria-expanded={showAdvanced} className="ml-auto">
          {showAdvanced ? "Hide advanced settings" : "Advanced settings"}
        </Button>
      </div>

      {rule && (
        <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
          {rule}
        </p>
      )}

      <Card className="gap-2 p-4">
        <p className="text-sm font-medium">How it will work</p>
        <ol className="flex flex-col gap-1 text-sm text-muted-foreground">
          {describeSequence(steps).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">
          Approvers are found from each requester&apos;s own reporting line when they submit. Nobody approves their own request or one from their
          manager; a step nobody can take goes to HR, and nothing is approved automatically.
        </p>
      </Card>

      <label className="flex max-w-xl flex-col gap-1 text-sm">
        <span className="font-medium">Note about this change</span>
        <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={1000} placeholder="e.g. Add HR sign-off after the manager" />
        <span className="text-xs text-muted-foreground">Kept in the version history.</span>
      </label>

      {showAdvanced && (
        <div className="flex flex-col gap-2 rounded-md border p-4">
          <p className="text-sm font-medium">Advanced: sample request fields</p>
          <p className="text-xs text-muted-foreground">Only needed to check conditional steps, e.g. amount = 60000.</p>
          <PayloadRows rows={payload} onChange={onPayload} />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={busy || !structural.success} onClick={doSave}>
          Save draft
        </Button>
      </div>

      <section aria-labelledby="check-heading" className="flex flex-col gap-3 border-t pt-4">
        <h3 id="check-heading" className="font-medium">
          Preview for an employee
        </h3>
        <p className="text-sm text-muted-foreground">
          Pick an employee to see who would actually approve their request today. Publishing needs a preview with no blocking problem.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full max-w-md">
            <PersonPicker value={sample} onChange={onSample} label="Employee" />
          </div>
          <Button type="button" variant="outline" disabled={busy || !structural.success || !sample} onClick={doPreview}>
            Preview
          </Button>
        </div>

        {preview && <PreviewResult preview={preview} steps={steps} edited={edited} canPublish={canPublish} />}
      </section>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3 border-t pt-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Effective from</span>
          <Input type="date" value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} className="w-44" />
        </label>
        <Button type="button" disabled={busy || !canPublish} onClick={() => setConfirmPublish(true)}>
          Publish
        </Button>
        {blocked && !canPublish && <p className="basis-full text-sm text-muted-foreground">{blocked}</p>}
      </div>

      <AlertDialog open={confirmPublish} onOpenChange={setConfirmPublish}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Publish version {nextVersion}?</AlertDialogTitle>
            <AlertDialogDescription>
              {scope.departmentId
                ? `This workflow will apply to new ${scope.departmentName} resignation requests from ${formatDay(effectiveFrom)}. Other departments are not affected.`
                : `${title} will use this workflow for requests submitted from ${formatDay(effectiveFrom)}.`}{" "}
              Requests already in progress keep the workflow they started with.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ol className="flex flex-col gap-1 text-sm">
            {describeSequence(steps).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button onClick={doPublish} disabled={busy}>
              Publish
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close without saving?</AlertDialogTitle>
            <AlertDialogDescription>Your unsaved changes are discarded. Anything already saved as a draft stays.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmLeave(false);
                onDirtyChange(false);
                onDone();
              }}
            >
              Discard changes
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** One approval step: who approves and the time limit. Technical fields only appear under Advanced settings. */
function StepCard({
  index,
  step,
  last,
  showAdvanced,
  onChange,
  onMove,
  onRemove,
}: {
  index: number;
  step: ApprovalChainStep;
  last: boolean;
  showAdvanced: boolean;
  onChange: (next: ApprovalChainStep) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const number = index + 1;
  const optionId = approverOptionId(step);
  const option = APPROVER_OPTIONS.find((candidate) => candidate.id === optionId);
  const checked = approvalChainStepSchema.safeParse(step);
  const condition = describeCondition(step);

  return (
    <li className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Step {number}</span>
        <div className="flex gap-1">
          <Button type="button" variant="ghost" size="icon-sm" onClick={() => onMove(-1)} disabled={index === 0} aria-label={`Move step ${number} up`}>
            <ArrowUp className="size-4" />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" onClick={() => onMove(1)} disabled={last} aria-label={`Move step ${number} down`}>
            <ArrowDown className="size-4" />
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove step ${number}`}>
            <Trash2 className="size-4" />
            Remove step
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <label className="flex min-w-0 flex-col gap-1 text-sm">
          <span className="font-medium">Approver</span>
          <select
            aria-label={`Step ${number} approver`}
            value={optionId}
            onChange={(event) => onChange(applyApproverOption(step, event.target.value))}
            className={SELECT_CLASS}
          >
            {optionId === CUSTOM_APPROVER && (
              <option value={CUSTOM_APPROVER} disabled>
                {approverLabel(step)} (advanced)
              </option>
            )}
            {APPROVER_OPTIONS.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Approval time limit</span>
          <div className="flex items-center gap-2">
            <Input
              aria-label={`Step ${number} approval time limit in hours`}
              type="number"
              inputMode="numeric"
              min={1}
              max={APPROVAL_SLA_MAX_HOURS}
              value={step.slaHours ?? ""}
              placeholder="None"
              onChange={(event) => {
                const raw = event.target.value;
                const next = { ...step };
                if (raw === "") delete next.slaHours;
                else next.slaHours = Number(raw);
                onChange(next);
              }}
            />
            <span className="text-muted-foreground">hours</span>
          </div>
        </label>
      </div>

      <p className="text-xs text-muted-foreground">
        {option
          ? option.hint
          : "This step uses a setting the simple editor can't show. It is kept as it is; change it under Advanced settings, or pick an approver above to replace it."}
        {step.slaHours === undefined && " Optional time limit: reminders go out as it nears, and the step escalates when it passes."}
      </p>
      {condition && <p className="text-xs text-muted-foreground">This step applies {condition} (set under Advanced settings).</p>}
      {!checked.success && <p className="text-xs text-destructive">{checked.error.issues[0]?.message}</p>}

      {showAdvanced && <AdvancedStepFields number={number} step={step} onChange={onChange} />}
    </li>
  );
}

/** The engine's full step: approver kind, manager level, role code, named user, condition. Same fields as before spec 39's builder. */
function AdvancedStepFields({ number, step, onChange }: { number: number; step: ApprovalChainStep; onChange: (next: ApprovalChainStep) => void }) {
  const setKind = (kind: ApprovalStepKind) => {
    const base: ApprovalChainStep = { kind };
    if (step.slaHours !== undefined) base.slaHours = step.slaHours;
    if (step.condition !== undefined) base.condition = step.condition;
    if (kind === "reporting_manager") onChange({ ...base, level: 1 });
    else if (kind === "role") onChange({ ...base, roleCode: "" });
    else if (kind === "user") onChange({ ...base, userId: "" });
    else onChange(base);
  };

  return (
    <div className="flex flex-col gap-3 border-t pt-3 text-sm">
      <p className="font-medium">Advanced settings</p>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={`Step ${number} approver kind`} value={step.kind} onChange={(event) => setKind(event.target.value as ApprovalStepKind)} className={`${SELECT_CLASS} w-48`}>
          {APPROVAL_STEP_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {STEP_KIND_LABEL[kind]}
            </option>
          ))}
        </select>
        {step.kind === "reporting_manager" && (
          <Input aria-label={`Step ${number} levels up`} type="number" min={1} max={5} value={step.level ?? 1} onChange={(event) => onChange({ ...step, level: Number(event.target.value) })} className="w-20" />
        )}
        {step.kind === "role" && (
          <Input aria-label={`Step ${number} role code`} value={step.roleCode ?? ""} onChange={(event) => onChange({ ...step, roleCode: event.target.value.trim() })} placeholder="Role code, e.g. finance_executive" className="w-64" />
        )}
        {step.kind === "user" && (
          <Input aria-label={`Step ${number} approver user id`} value={step.userId ?? ""} onChange={(event) => onChange({ ...step, userId: event.target.value.trim() })} placeholder="Approver's user id" className="w-72" />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Only if</span>
        <Input
          aria-label={`Step ${number} condition field`}
          value={step.condition?.field ?? ""}
          placeholder="field, e.g. amount"
          className="w-40"
          onChange={(event) => {
            const field = event.target.value.trim();
            if (field) onChange({ ...step, condition: { field, op: step.condition?.op ?? "gt", value: step.condition?.value ?? 0 } });
            else {
              const next = { ...step };
              delete next.condition;
              onChange(next);
            }
          }}
        />
        {step.condition && (
          <>
            <select
              aria-label={`Step ${number} comparison`}
              value={step.condition.op}
              onChange={(event) => onChange({ ...step, condition: { ...step.condition!, op: event.target.value as (typeof APPROVAL_CONDITION_OPS)[number] } })}
              className={`${SELECT_CLASS} w-20`}
            >
              {APPROVAL_CONDITION_OPS.map((op) => (
                <option key={op} value={op}>
                  {op}
                </option>
              ))}
            </select>
            <Input
              aria-label={`Step ${number} condition value`}
              value={String(step.condition.value)}
              onChange={(event) => {
                const raw = event.target.value;
                const numeric = raw.trim() !== "" && Number.isFinite(Number(raw));
                onChange({ ...step, condition: { ...step.condition!, value: numeric ? Number(raw) : raw } });
              }}
              className="w-32"
            />
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">Stored as: {describeStep(step)}</p>
    </div>
  );
}

function PersonPicker({ value, onChange, label }: { value: Sample | null; onChange: (person: Sample | null) => void; label: string }) {
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<Person[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const search = async () => {
    try {
      const result = await apiClient<{ items: Person[] }>(`/api/core-hr/employees/managers?q=${encodeURIComponent(query.trim())}`);
      setOptions(result.items);
      setFailed(null);
    } catch (err) {
      setFailed(errorText(err));
    }
  };

  return (
    <div className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <Input aria-label={`Find ${label.toLowerCase()}`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name or employee code" />
        <Button type="submit" variant="outline" size="sm" className="h-9">
          Find
        </Button>
      </form>
      {value && <p className="text-xs">Checking as {value.name}.</p>}
      {failed && <p className="text-xs text-destructive">{failed}</p>}
      {options && options.length === 0 && <p className="text-xs text-muted-foreground">No employee matches.</p>}
      {options && options.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-auto rounded-md border p-1">
          {options.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                className="w-full rounded px-2 py-1 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                onClick={() => {
                  onChange({ id: person.id, name: person.name });
                  setOptions(null);
                }}
              >
                {person.name}
                {person.code ? <span className="text-xs text-muted-foreground"> · {person.code}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PayloadRows({ rows, onChange }: { rows: Payload; onChange: (rows: Payload) => void }) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {rows.map((row, index) => (
        <div key={index} className="flex flex-wrap gap-2">
          <Input aria-label={`Field ${index + 1} name`} value={row.key} onChange={(event) => onChange(rows.map((item, at) => (at === index ? { ...item, key: event.target.value } : item)))} placeholder="amount" className="w-44" />
          <Input aria-label={`Field ${index + 1} value`} value={row.value} onChange={(event) => onChange(rows.map((item, at) => (at === index ? { ...item, value: event.target.value } : item)))} placeholder="60000" className="w-44" />
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(rows.filter((_, at) => at !== index))}>
            Remove
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => onChange([...rows, { key: "", value: "" }])}>
        Add field
      </Button>
    </div>
  );
}

const VERSION_STATUS_LABEL: Record<string, string> = { active: "Published", retired: "Replaced" };

function VersionRow({
  requestType,
  scope,
  version,
  inForceVersion,
  sample,
  payload,
  onChanged,
}: {
  requestType: string;
  scope: Scope;
  version: Version;
  inForceVersion: number | null;
  sample: Sample | null;
  payload: Payload;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const restore = async () => {
    if (!sample) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient(`/api/approvals/chains/${requestType}/rollback`, {
        method: "POST",
        body: {
          version: version.version,
          effectiveFrom: date,
          changeReason: reason.trim(),
          requesterEmployeeId: sample.id,
          payload: payloadObject(payload),
          ...scopeBody(scope),
        },
      });
      toast.success(`Version ${version.version} restored as a new version`);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Version {version.version}</span>
          {version.version === inForceVersion ? <StatusBadge status="active" label="In force" /> : <Badge variant="outline">{VERSION_STATUS_LABEL[version.status] ?? version.status}</Badge>}
          <span className="text-muted-foreground">from {formatDay(version.effectiveFrom)}</span>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
          {open ? "Close" : "Restore"}
        </Button>
      </div>
      <p className="mt-1">{version.useCompanyDefault ? "Uses the company default workflow" : version.steps.map((step) => approverLabel(step)).join(" → ")}</p>
      <p className="text-xs text-muted-foreground">{version.changeReason}</p>
      {open && (
        <div className="mt-2 flex flex-col gap-2">
          <Textarea aria-label="Why restore this version" value={reason} onChange={(event) => setReason(event.target.value)} rows={2} placeholder="Why this version should apply again" />
          <Input aria-label="Restore effective from" type="date" value={date} onChange={(event) => setDate(event.target.value)} className="w-44" />
          {!sample && <p className="text-xs text-muted-foreground">Choose an employee to check the restore against, above.</p>}
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <Button type="button" size="sm" className="w-fit" disabled={busy || !sample || reason.trim().length === 0} onClick={restore}>
            Restore as a new version
          </Button>
        </div>
      )}
    </li>
  );
}
