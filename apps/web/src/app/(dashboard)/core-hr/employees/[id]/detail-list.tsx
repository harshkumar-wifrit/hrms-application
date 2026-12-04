import type { ReactNode } from "react";
import { Pencil, Plus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardAction } from "@/components/ui/card";

export function Dash() {
  return <span className="text-muted-foreground">—</span>;
}

export function DetailList({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">{children}</dl>;
}

export function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-break-word">{children}</dd>
    </>
  );
}

/** The card header's action: Edit (or Add when there is nothing yet). Rendered only for someone the API lets save it. */
export function EditAction({ label = "Edit", add = false, onClick }: { label?: string; add?: boolean; onClick: () => void }) {
  return (
    <CardAction>
      <Button variant="outline" size="sm" onClick={onClick}>
        {add ? <Plus /> : <Pencil />} {label}
      </Button>
    </CardAction>
  );
}

/** Marks a section the viewer sees only as the last four (or initials): their access is masked, or it is their own record. */
export function MaskedBadge() {
  return (
    <Badge variant="secondary" className="font-normal">
      Masked
    </Badge>
  );
}
