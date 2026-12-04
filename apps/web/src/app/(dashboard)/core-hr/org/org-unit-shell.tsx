"use client";

import type { ReactNode } from "react";
import { Plus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, ForbiddenState, LoadingState, ModuleLockedState } from "@/components/states";
import type { LoadFailure } from "./use-org-units";

/**
 * The card chrome shared by legal entities, branches and cost centres: title, count, Add button and the
 * loading / empty / error / locked / forbidden states. The table itself is the `children`.
 */
export function OrgUnitShell({
  title,
  description,
  items,
  failure,
  onRetry,
  onAdd,
  addDisabled = false,
  empty,
  className,
  children,
}: {
  title: string;
  description: string;
  items: unknown[] | null;
  failure: LoadFailure | null;
  onRetry: () => void;
  onAdd: () => void;
  addDisabled?: boolean;
  empty: { icon: LucideIcon; title: string; description: string; actionLabel: string };
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={className}>
      <CardHeader className="border-b">
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
        <CardAction>
          <Button size="sm" disabled={!items || addDisabled} onClick={onAdd}>
            <Plus /> Add
          </Button>
        </CardAction>
      </CardHeader>

      <CardContent>
        {failure?.kind === "locked" ? (
          <ModuleLockedState className="border-0" />
        ) : failure?.kind === "forbidden" ? (
          <ForbiddenState variant="role" className="border-0" />
        ) : failure ? (
          <ErrorState message={failure.message} onRetry={onRetry} className="border-0" />
        ) : !items ? (
          <LoadingState count={4} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={empty.icon}
            title={empty.title}
            description={empty.description}
            action={addDisabled ? undefined : { label: empty.actionLabel, onClick: onAdd }}
            className="border-0"
          />
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}
