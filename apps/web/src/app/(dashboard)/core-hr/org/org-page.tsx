"use client";

import { useState } from "react";
import { OrgKind } from "@hrms/shared";
import { BranchCard } from "./branch-card";
import { CostCentreCard } from "./cost-centre-card";
import { LegalEntityCard } from "./legal-entity-card";
import { OrgCard } from "./org-card";

export function OrgPage() {
  // Bumped when a legal entity is saved, so the branches card re-reads the names it groups by.
  const [entitiesVersion, setEntitiesVersion] = useState(0);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Organization</h1>
        <p className="text-sm text-muted-foreground">
          Legal entities, branches, cost centres, departments and designations — used on employee records, filters and reports.
        </p>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <LegalEntityCard onChanged={() => setEntitiesVersion((version) => version + 1)} />
        <BranchCard refreshKey={entitiesVersion} />
        <CostCentreCard />
        <OrgCard kind={OrgKind.Department} noun="department" title="Departments" />
        <OrgCard kind={OrgKind.Designation} noun="designation" title="Designations" />
      </div>
    </div>
  );
}
