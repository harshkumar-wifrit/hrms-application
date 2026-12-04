import { AlertTriangle, ArrowUp, Ban, CheckCircle2, CircleHelp, Clock3, LockKeyhole, Pencil, RotateCcw, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { getStatusBadgeClassName } from "@/lib/status";
import { cn } from "@/lib/utils";

const STATUS_ICONS = {
  draft: Pencil,
  pending: Clock3,
  waiting: Clock3,
  approved: CheckCircle2,
  rejected: XCircle,
  sent_back: RotateCcw,
  withdrawn: Ban,
  cancelled: Ban,
  escalated: ArrowUp,
  locked: LockKeyhole,
  skipped: CircleHelp,
  not_started: CircleHelp,
  submitted: Clock3,
  verified: CheckCircle2,
  returned: RotateCcw,
  confirmed: CheckCircle2,
  open: Clock3,
  done: CheckCircle2,
  overdue: AlertTriangle,
} as const;

/** Shared status treatment: icon plus label, so colour never carries the meaning alone. */
export function StatusBadge({ status, label, className }: { status: string; label?: string; className?: string }) {
  const Icon = STATUS_ICONS[status as keyof typeof STATUS_ICONS] ?? CircleHelp;
  return <Badge className={cn(getStatusBadgeClassName(status), "inline-flex items-center gap-1", className)}>
    <Icon aria-hidden="true" className="size-3" />{label ?? status.replaceAll("_", " ")}
  </Badge>;
}
