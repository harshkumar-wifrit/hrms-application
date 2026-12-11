"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, FileText, Plus } from "lucide-react";
import { toast } from "sonner";
import type { PolicyEndImpact, PolicyListResponse, PolicyTypeDetail, PolicyTypeSummary, PolicyVersionItem } from "@hrms/shared";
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
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EmptyState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { apiClient, ApiError } from "@/lib/api-client";
import { FailureView } from "./failure-view";
import { formatDay, VERSION_STATE_LABELS, versionRange, versionState, type VersionState } from "./policy-format";
import { requestTypeTitle } from "./approvals/chain-format";
import { layoutPolicyCategories, MOVED_TO_SIDEBAR_POLICY_TYPES, NOT_CONFIGURED_HINTS, type PolicyCardConfig } from "./policy-categories";
import { PolicyVersionSheet } from "./policy-version-sheet";
import { CancelDialog } from "./policy-cancel-dialog";
import { isAttendancePolicyType } from "./policy-attendance-view";
import { ReasonField } from "./reason-field";
import { Field } from "./field";
import { reasonError } from "./settings-format";
import { useApiResource } from "./use-api-resource";

type ApprovalChainTypeList = {
  items: Array<{
    requestType: string;
    inForce: { version: number; effectiveFrom: string; stepCount: number } | null;
    hasDraft: boolean;
  }>;
};

/**
 * Policies (spec 33): the company's versioned, effective-dated rules, grouped by category (spec: policy-categories.ts).
 * Each card is the same flat policy card; a type opens to its version timeline and the New version flow. The Approval
 * chains cards (profile change, resignation) link to the shared approval-chain screen with their own request type
 * selected; history is reached per policy through the same detail view.
 */
export function PoliciesTab({ canConfigureApprovals }: { canConfigureApprovals: boolean }) {
  const [openType, setOpenType] = useState<string | null>(null);
  const { data, failure, reload } = useApiResource<PolicyListResponse>("/api/settings/policies");

  if (openType) {
    return (
      <PolicyDetail
        type={openType}
        onBack={() => {
          setOpenType(null);
          reload();
        }}
      />
    );
  }

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;

  const open = (type: string) => setOpenType(type);
  const sections = groupCards(data.items);

  return (
    <div className="flex flex-col gap-8">
      {sections.map(({ category, cards }) => (
        <section key={category.id} aria-labelledby={`policy-category-${category.id}`} className="space-y-3">
          <h2 id={`policy-category-${category.id}`} className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
            {category.label}
          </h2>
          {category.id === "approvals" ? (
            <ApprovalChainCards cards={cards} canConfigure={canConfigureApprovals} />
          ) : (
            <ul className="grid gap-3">
              {cards.map((card) => (
                <li key={cardKey(card)}>{renderCard(card, data.items, open)}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

const cardKey = (card: PolicyCardConfig) =>
  card.kind === "policy" ? `policy:${card.type}` : card.kind === "approval-chain" ? `approval:${card.requestType}` : card.kind;

function groupCards(items: PolicyTypeSummary[]) {
  return layoutPolicyCategories(items.map((item) => item.type));
}

function renderCard(card: PolicyCardConfig, items: PolicyTypeSummary[], open: (type: string) => void) {
  switch (card.kind) {
    case "policy": {
      const item = items.find((candidate) => candidate.type === card.type);
      return item ? <PolicyCard item={item} onOpen={() => open(item.type)} /> : null;
    }
    case "approval-chain":
      return null; // Rendered together by ApprovalChainCards, from one request.
    case "exit-rules":
      return <ExitRulesCard />;
    case "policy-history":
      return <PolicyHistoryCard items={items} onOpen={open} />;
  }
}

/** The flat policy card. Shared by every policy type; a type with no published version says so instead of implying defaults. */
function PolicyCard({ item, onOpen }: { item: PolicyTypeSummary; onOpen: () => void }) {
  const hint = NOT_CONFIGURED_HINTS[item.type];
  const notConfigured = !item.current && !item.upcoming && hint !== undefined;

  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-medium">{item.label}</h3>
            {item.current ? (
              <Badge variant="secondary">Version {item.current.version}</Badge>
            ) : notConfigured ? (
              <Badge variant="outline">Not configured</Badge>
            ) : (
              <Badge variant="outline">Built-in defaults</Badge>
            )}
            {item.upcoming && <Badge variant="outline">Next: version {item.upcoming.version} from {formatDay(item.upcoming.effectiveFrom)}</Badge>}
            {item.hasDraft && <Badge variant="outline">Draft waiting</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">{item.summary}</p>
          <p className="text-xs text-muted-foreground">
            {item.current
              ? `In force since ${formatDay(item.current.effectiveFrom)} · ${item.versionCount} published ${item.versionCount === 1 ? "version" : "versions"}`
              : item.upcoming
                ? `The defaults apply until ${formatDay(item.upcoming.effectiveFrom)}, when version ${item.upcoming.version} takes over.`
                : notConfigured
                  ? hint
                  : "Nothing published yet, so the defaults apply."}
          </p>
        </div>
        <Button variant="outline" onClick={onOpen} aria-label={`Manage ${item.label}`}>
          Manage
        </Button>
      </div>
    </Card>
  );
}

/** Same frame as PolicyCard for the cards that are not policy versions. */
function CardFrame({ title, badge, children, action }: { title: string; badge?: ReactNode; children: ReactNode; action: ReactNode }) {
  return (
    <Card className="gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-medium">{title}</h3>
            {badge}
          </div>
          {children}
        </div>
        {action}
      </div>
    </Card>
  );
}

/**
 * The Approval chains category: one card per request type, each showing its own published workflow. Both cards read
 * the same existing list (`GET /api/approvals/chains`), fetched once. Without approval:configure the list is not
 * requested at all, and the cards are read-only with Configure disabled.
 */
function ApprovalChainCards({ cards, canConfigure }: { cards: PolicyCardConfig[]; canConfigure: boolean }) {
  const requestTypes = cards.flatMap((card) => (card.kind === "approval-chain" ? [card.requestType] : []));
  return (
    <ul className="grid gap-3">
      {canConfigure ? (
        <ApprovalChainStatuses requestTypes={requestTypes} />
      ) : (
        requestTypes.map((requestType) => (
          <li key={requestType}>
            <CardFrame
              title={requestTypeTitle(requestType)}
              badge={<Badge variant="outline">Approval chain</Badge>}
              action={
                <Button variant="outline" disabled aria-describedby={`approval-note-${requestType}`}>
                  Configure
                </Button>
              }
            >
              <p className="text-sm text-muted-foreground">Only approval administrators can view or change this workflow.</p>
              <p id={`approval-note-${requestType}`} className="sr-only">
                Configure is unavailable: changing an approval workflow needs approval-chain access.
              </p>
            </CardFrame>
          </li>
        ))
      )}
    </ul>
  );
}

function ApprovalChainStatuses({ requestTypes }: { requestTypes: string[] }) {
  const chains = useApiResource<ApprovalChainTypeList>("/api/approvals/chains");

  return (
    <>
      {requestTypes.map((requestType) => {
        const item = chains.data?.items.find((candidate) => candidate.requestType === requestType);
        // A type the server does not list (its module is off) has nothing to configure, so its card is not shown.
        if (chains.data && !item) return null;
        const title = requestTypeTitle(requestType);

        let badge: ReactNode = <Badge variant="outline">Loading</Badge>;
        let summary = "Loading…";
        if (chains.failure) {
          badge = <Badge variant="outline">Unavailable</Badge>;
          summary = "Could not load the workflow status. Try again later.";
        } else if (item) {
          if (item.inForce) {
            const steps = item.inForce.stepCount;
            badge = <StatusBadge status="active" label="Active" />;
            summary = `Active · ${steps} ${steps === 1 ? "step" : "steps"} · version ${item.inForce.version}, in force since ${formatDay(item.inForce.effectiveFrom)}`;
          } else {
            badge = <Badge variant="outline">Not configured</Badge>;
            summary = "Configure and publish an approval workflow.";
          }
        }

        return (
          <li key={requestType}>
            <CardFrame
              title={title}
              badge={
                <>
                  {badge}
                  {item?.hasDraft && <Badge variant="outline">Draft waiting</Badge>}
                </>
              }
              action={
                <Link href={`/settings/approvals?type=${encodeURIComponent(requestType)}`} className={buttonVariants({ variant: "outline" })} aria-label={`Configure ${title}`}>
                  Configure
                </Link>
              }
            >
              <p className="text-sm text-muted-foreground">{summary}</p>
            </CardFrame>
          </li>
        );
      })}
    </>
  );
}

function ExitRulesCard() {
  return (
    <CardFrame
      title="Exit rules"
      badge={<Badge variant="outline">Coming later</Badge>}
      action={
        <Button variant="outline" disabled>
          Coming later
        </Button>
      }
    >
      <p className="text-sm text-muted-foreground">Additional exit and resignation rules will be configurable in a future update.</p>
    </CardFrame>
  );
}

/**
 * Version history is per policy (its Manage view lists every version). This card lists the policies to pick from, so the
 * history is reached without loading every version on the Settings page.
 */
function PolicyHistoryCard({ items: allItems, onOpen }: { items: PolicyTypeSummary[]; onOpen: (type: string) => void }) {
  const [picking, setPicking] = useState(false);
  // Attendance policies moved to Attendance & Leave → Shifts & Policies, where their versions are listed.
  const items = allItems.filter((item) => !MOVED_TO_SIDEBAR_POLICY_TYPES.includes(item.type));

  return (
    <>
      <CardFrame
        title="History"
        action={
          <Button variant="outline" onClick={() => setPicking(true)} disabled={items.length === 0}>
            View
          </Button>
        }
      >
        <p className="text-sm text-muted-foreground">Review published policy versions, effective dates and configuration changes.</p>
      </CardFrame>

      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Policy versions &amp; history</DialogTitle>
            <DialogDescription>Choose a policy to see its versions, effective dates and who changed them.</DialogDescription>
          </DialogHeader>
          <ul className="divide-y rounded-md border">
            {items.map((item) => (
              <li key={item.type} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="font-medium">{item.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {item.versionCount === 0 ? "No published versions" : `${item.versionCount} published ${item.versionCount === 1 ? "version" : "versions"}`}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setPicking(false);
                    onOpen(item.type);
                  }}
                >
                  Open history
                </Button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}

type SheetState = { kind: "new" } | { kind: "edit"; draft: PolicyVersionItem; reviewFirst: boolean } | { kind: "copy"; version: PolicyVersionItem } | { kind: "replace"; version: PolicyVersionItem };

// Tones come from the shared status map: a draft is a warning-toned "waiting", in force is success, upcoming is info. An ended
// version is history, not a problem, so it is a plain outline badge instead.
export const STATE_STATUS: Record<VersionState, string> = { draft: "invited", active: "active", upcoming: "queued", ended: "inactive", cancelled: "suspended" };

export function PolicyDetail({ type, onBack, backLabel = "All policies" }: { type: string; onBack: () => void; backLabel?: string }) {
  const { data, failure, reload } = useApiResource<PolicyTypeDetail>(`/api/settings/policies/${type}`);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [discarding, setDiscarding] = useState<PolicyVersionItem | null>(null);
  const [deactivating, setDeactivating] = useState<PolicyVersionItem | null>(null);
  const [cancelling, setCancelling] = useState<PolicyVersionItem | null>(null);

  const back = (
    <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2 w-fit">
      <ArrowLeft className="size-4" />
      {backLabel}
    </Button>
  );

  if (failure) {
    return (
      <div className="space-y-3">
        {back}
        <FailureView failure={failure} onRetry={reload} />
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-3">
        {back}
        <LoadingState />
      </div>
    );
  }

  const hasDraftForCompany = data.versions.some((version) => version.status === "draft" && version.scopeType === "none");

  return (
    <div className="space-y-4">
      {back}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{data.type.label}</h2>
          <p className="text-sm text-muted-foreground">{data.type.summary}</p>
        </div>
        <Button onClick={() => setSheet({ kind: "new" })}>
          <Plus className="size-4" />
          New version
        </Button>
      </div>

      {data.versions.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No versions yet"
          description={type === "leave_rules" ? "No leave policy applies yet. Publish a version to configure leave." : "The built-in defaults apply. Publish a version to set your own; it can start on any date."}
          action={{ label: "New version", onClick: () => setSheet({ kind: "new" }) }}
        />
      ) : (
        <Card className="gap-0 py-0">
          <ul className="divide-y">
            {data.versions.map((version) => (
              <VersionRow
                key={version.id}
                version={version}
                today={data.today}
                onEdit={() => setSheet({ kind: "edit", draft: version, reviewFirst: false })}
                onPublish={() => setSheet({ kind: "edit", draft: version, reviewFirst: true })}
                onDiscard={() => setDiscarding(version)}
                copyLabel={isAttendancePolicyType(data.type.type) ? "Duplicate" : "Use as new version"}
                onCopy={() => setSheet({ kind: "copy", version })}
                onDeactivate={() => setDeactivating(version)}
                onReplace={() => setSheet({ kind: "replace", version })}
                onCancel={() => setCancelling(version)}
              />
            ))}
          </ul>
        </Card>
      )}

      {hasDraftForCompany && sheet === null && (
        <p className="text-xs text-muted-foreground">A company-wide draft is waiting. Publish or discard it before starting another.</p>
      )}

      {sheet && (
        <PolicyVersionSheet
          key={sheet.kind === "edit" ? sheet.draft.id : sheet.kind === "new" ? "new" : `${sheet.kind}-${sheet.version.id}`}
          detail={data}
          draft={sheet.kind === "edit" ? sheet.draft : undefined}
          copyFrom={sheet.kind === "copy" ? sheet.version : undefined}
          replacing={sheet.kind === "replace" ? sheet.version : undefined}
          reviewFirst={sheet.kind === "edit" && sheet.reviewFirst}
          onClose={() => setSheet(null)}
          onSaved={reload}
        />
      )}

      {discarding && <DiscardDialog version={discarding} onClose={() => setDiscarding(null)} onDone={reload} />}
      {deactivating && <DeactivateDialog version={deactivating} today={data.today} onClose={() => setDeactivating(null)} onDone={reload} />}
      {cancelling && <CancelDialog version={cancelling} onClose={() => setCancelling(null)} onDone={reload} />}
    </div>
  );
}

function VersionRow({
  version,
  today,
  copyLabel,
  onEdit,
  onPublish,
  onDiscard,
  onCopy,
  onDeactivate,
  onReplace,
  onCancel,
}: {
  version: PolicyVersionItem;
  today: string;
  copyLabel: string;
  onEdit: () => void;
  onPublish: () => void;
  onDiscard: () => void;
  onCopy: () => void;
  onDeactivate: () => void;
  onReplace: () => void;
  onCancel: () => void;
}) {
  const state = versionState(version, today);

  return (
    <li className="space-y-2 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">Version {version.version}</span>
          {state === "ended" ? (
            <Badge variant="outline">{VERSION_STATE_LABELS[state]}</Badge>
          ) : (
            <StatusBadge status={STATE_STATUS[state]} label={VERSION_STATE_LABELS[state]} />
          )}
          <Badge variant="outline">{version.scopeLabel}</Badge>
        </div>
        <span className="text-sm tabular-nums text-muted-foreground">{versionRange(version)}</span>
      </div>

      <p className="text-sm">{version.summary}</p>

      <p className="text-xs text-muted-foreground">
        {version.createdBy} · {version.changeReason}
        {version.approvedBy && version.approvedBy !== version.createdBy ? ` · published by ${version.approvedBy}` : ""}
      </p>

      {version.status === "draft" && (
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" onClick={onPublish}>
            Review &amp; publish
          </Button>
          <Button size="sm" variant="outline" onClick={onEdit}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" onClick={onDiscard}>
            Discard
          </Button>
        </div>
      )}
      {version.status !== "draft" && (
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" variant="outline" onClick={onCopy}>{copyLabel}</Button>
          {version.status === "active" && <Button size="sm" variant="outline" onClick={onDeactivate}>End this version</Button>}
          {state === "upcoming" && <><Button size="sm" variant="outline" onClick={onReplace}>Edit upcoming</Button><Button size="sm" variant="ghost" onClick={onCancel}>Cancel upcoming</Button></>}
        </div>
      )}
    </li>
  );
}

/** Confirm, then discard a draft. A published version has no such button: it is never deleted. */
export function DiscardDialog({ version, onClose, onDone }: { version: PolicyVersionItem; onClose: () => void; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleDiscard() {
    setError(null);
    setIsSubmitting(true);
    try {
      await apiClient(`/api/settings/policies/versions/${version.id}`, { method: "DELETE" });
      toast.success("Draft discarded", { description: "Recorded in the audit log." });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This draft no longer exists.");
        onDone();
        onClose();
      } else {
        setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this draft?</AlertDialogTitle>
          <AlertDialogDescription>
            This draft will be permanently removed. It was never published, so nothing in force changes. The deletion is recorded in the audit log.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={handleDiscard} disabled={isSubmitting}>
            {isSubmitting ? "Deleting…" : "Delete"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Ends the latest version on a chosen date. Policy resolution then considers any less-specific version. */
export function DeactivateDialog({
  version,
  today,
  warning,
  impact: showImpact = false,
  onClose,
  onDone,
}: {
  version: PolicyVersionItem;
  today: string;
  warning?: string;
  /** Attendance policies: ask the server what ending on the chosen date would leave uncovered. */
  impact?: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const earliest = dayAfter(version.effectiveFrom);
  const date = dayAfter(today > version.effectiveFrom ? today : version.effectiveFrom);
  const [effectiveFrom, setEffectiveFrom] = useState(date);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reasonMessage, setReasonMessage] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Each result is tagged with the version and date it was computed for, so a result for an earlier date is never shown
  // and "loading" is derived rather than set synchronously inside the effect.
  const impactKey = `${version.id}|${effectiveFrom}`;
  const [impactResult, setImpactResult] = useState<{ key: string; status: "ready" | "failed"; impact?: PolicyEndImpact } | null>(null);
  const impactForKey = impactResult?.key === impactKey ? impactResult : null;
  const impactStatus = impactForKey?.status ?? "loading";
  const impact = impactForKey?.impact;

  // The server computes the impact for the chosen date (read-only); the confirm action re-checks the date on the server too.
  useEffect(() => {
    if (!showImpact) return;
    let cancelled = false;
    apiClient<PolicyEndImpact>(`/api/settings/policies/versions/${version.id}/end-impact?effectiveFrom=${encodeURIComponent(effectiveFrom)}`)
      .then((result) => {
        if (!cancelled) setImpactResult({ key: impactKey, status: "ready", impact: result });
      })
      .catch(() => {
        if (!cancelled) setImpactResult({ key: impactKey, status: "failed" });
      });
    return () => {
      cancelled = true;
    };
  }, [showImpact, version.id, effectiveFrom, impactKey]);
  const blockingIssues = impact?.issues ?? [];

  async function handleDeactivate() {
    const message = reasonError(reason);
    setReasonMessage(message);
    if (message || effectiveFrom < earliest || blockingIssues.length > 0) return;
    setError(null);
    setIsSubmitting(true);
    try {
      await apiClient(`/api/settings/policies/versions/${version.id}/deactivate`, {
        method: "POST",
        body: { effectiveFrom, changeReason: reason.trim() },
      });
      toast.success(`Version ${version.version} ends ${formatDay(dayBefore(effectiveFrom))}`, { description: "The change and reason were recorded in the audit log." });
      onDone();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field === "changeReason") setReasonMessage(err.message);
      else setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>End version {version.version}?</AlertDialogTitle>
          <AlertDialogDescription>
            This version ends the day before the date below. From that date, a less-specific policy can apply. Attendance requires a published policy for every evaluated employee and date.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {warning && (
          <div role="note" className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
            {warning}
          </div>
        )}
        {showImpact && impactStatus === "loading" &&<p role="status" className="text-sm text-muted-foreground">Checking who this affects…</p>}
        {showImpact && impactStatus === "failed" && (
          <p role="alert" className="text-sm text-muted-foreground">The impact could not be checked for this date. Try another date or reload.</p>
        )}
        {blockingIssues.length > 0 && (
          <div role="alert" className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
            {blockingIssues.map((issue) => (
              <p key={issue}>{issue}</p>
            ))}
          </div>
        )}
        {impact && blockingIssues.length === 0 && impact.warnings.length > 0 && (
          <div role="note" className="space-y-1 rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm">
            {impact.warnings.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
        <div className="space-y-3">
          <Field id="policy-deactivate-date" label="Effective from" hint="The first date this version no longer applies.">
            <Input id="policy-deactivate-date" type="date" min={earliest} value={effectiveFrom} onChange={(event) => setEffectiveFrom(event.target.value)} />
          </Field>
          <ReasonField id="policy-deactivate-reason" value={reason} onChange={setReason} error={reasonMessage} hint="Required. Recorded in the audit log." />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting}>Keep version</AlertDialogCancel>
          <Button variant="destructive" onClick={handleDeactivate} disabled={isSubmitting || !effectiveFrom || effectiveFrom < earliest || blockingIssues.length > 0}>
            {isSubmitting ? "Ending…" : "End version"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function dayAfter(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function dayBefore(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
