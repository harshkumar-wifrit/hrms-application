"use client";

import { useState } from "react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AuditTab } from "./audit-tab";
import { CompanyTab } from "./company-tab";
import { DeliveryLogTab } from "./delivery-log-tab";
import { PoliciesTab } from "./policies-tab";
import { RolesTab } from "./roles-tab";
import { SecurityTab } from "./security-tab";
import { SubscriptionTab } from "./subscription-tab";
import { UsersTab } from "./users-tab";

export function SettingsPage({
  companyName,
  timeZone,
  currentUserId,
  currentUserEmail,
  canManageCompany,
  canAssignRoles,
  canManageRoles,
  canConfigurePolicies,
  canReadAudit,
  canExportAudit,
  canConfigureApprovals,
  canConfigureOnboarding = false,
  requestedTab,
}: {
  companyName: string;
  /** The tenant's timezone as the server read it for this page load — every time on screen is shown in it. */
  timeZone: string;
  currentUserId: string;
  currentUserEmail: string;
  /** `settings:manage` — Company, Subscription, plus Invite/Disable/main-role inside Users. */
  canManageCompany: boolean;
  /** `role:assign` — opens Users (if not already open via `canManageCompany`) and its "Manage roles" action. */
  canAssignRoles: boolean;
  /** Spec 46 `onboarding:configure` — the link to Settings → Onboarding. */
  canConfigureOnboarding?: boolean;
  /** `role:manage` — Roles & permissions. */
  canManageRoles: boolean;
  /** `policy:configure` — the Policies tab (versioned, effective-dated rules). */
  canConfigurePolicies: boolean;
  /** `audit:read` — the Audit log tab (the Auditor's only one). */
  canReadAudit: boolean;
  /** `audit:export` — the CSV button inside it. */
  canExportAudit: boolean;
  /** `approval:configure` — the link to the approval chain screen (spec 39), which is its own page. */
  canConfigureApprovals: boolean;
  /** `?tab=` from the URL (the bell links to `notifications`, a failure notice to `delivery-log`); ignored unless the user has that tab. */
  requestedTab?: string;
}) {
  // Each tab gated on its own permission (spec 26a); the API enforces every one of these again.
  const tabs = [
    { value: "company", label: "Company", visible: canManageCompany },
    { value: "users", label: "Users", visible: canManageCompany || canAssignRoles },
    { value: "roles", label: "Roles & permissions", visible: canManageRoles },
    { value: "subscription", label: "Subscription", visible: canManageCompany },
    { value: "policies", label: "Policies", visible: canConfigurePolicies },
    { value: "audit", label: "Audit log", visible: canReadAudit },
    // Everyone has notification preferences; the company's delivery settings and templates inside it (spec 45) and the
    // delivery log follow Company.
    // Everyone has their own devices and password; the company's sign-in policy inside it follows Company.
    { value: "security", label: "Security", visible: true },
    { value: "delivery-log", label: "Delivery log", visible: canManageCompany },
  ].filter((candidate) => candidate.visible);

  const [tab, setTab] = useState<string>(tabs.find((candidate) => candidate.value === requestedTab)?.value ?? tabs[0]?.value ?? "");

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-muted-foreground">Settings for {companyName}.</p>
        <div className="flex flex-wrap gap-2">
          {canConfigureApprovals && (
            <Link href="/settings/approvals" className={buttonVariants({ variant: "outline", size: "sm", className: "mt-3" })}>
              Approval chains
            </Link>
          )}
          {canConfigureOnboarding && (
            <Link href="/settings/onboarding" className={buttonVariants({ variant: "outline", size: "sm", className: "mt-3" })}>
              Onboarding
            </Link>
          )}
        </div>
      </div>

      <Tabs value={tab} onValueChange={(next) => setTab(String(next))}>
        <div className="overflow-x-auto">
          <TabsList variant="line">
            {tabs.map(({ value, label }) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        {/* Each panel is mounted only while selected, so opening a tab always reads current data. */}
        {canManageCompany && (
          <TabsContent value="company" className="pt-2">
            {tab === "company" && <CompanyTab />}
          </TabsContent>
        )}
        {(canManageCompany || canAssignRoles) && (
          <TabsContent value="users" className="pt-2">
            {tab === "users" && (
              <UsersTab
                currentUserId={currentUserId}
                timeZone={timeZone}
                canManageUsers={canManageCompany}
                canAssignRoles={canAssignRoles}
                canManageRoles={canManageRoles}
              />
            )}
          </TabsContent>
        )}
        {canManageRoles && (
          <TabsContent value="roles" className="pt-2">
            {tab === "roles" && <RolesTab />}
          </TabsContent>
        )}
        {canManageCompany && (
          <TabsContent value="subscription" className="pt-2">
            {tab === "subscription" && <SubscriptionTab />}
          </TabsContent>
        )}
        {canConfigurePolicies && (
          <TabsContent value="policies" className="pt-2">
            {tab === "policies" && <PoliciesTab canConfigureApprovals={canConfigureApprovals} />}
          </TabsContent>
        )}
        {canReadAudit && (
          <TabsContent value="audit" className="pt-2">
            {tab === "audit" && <AuditTab timeZone={timeZone} canExport={canExportAudit} />}
          </TabsContent>
        )}
        <TabsContent value="security" className="pt-2">
          {tab === "security" && <SecurityTab timeZone={timeZone} canManagePolicy={canManageCompany} userEmail={currentUserEmail} />}
        </TabsContent>
        {canManageCompany && (
          <TabsContent value="delivery-log" className="pt-2">
            {tab === "delivery-log" && <DeliveryLogTab timeZone={timeZone} />}
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
