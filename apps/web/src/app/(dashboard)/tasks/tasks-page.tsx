"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardCheck } from "lucide-react";
import { toast } from "sonner";
import type { TaskListResponse, TaskView } from "@hrms/shared";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatDay } from "../core-hr/onboarding/onboarding-format";

type View = "open" | "done";

export function TasksPage() {
  const [view, setView] = useState<View>("open");
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<{ key: string; items: TaskView[] } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [completing, setCompleting] = useState<TaskView | null>(null);
  const key = `${view}:${version}`;
  const refresh = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    let ignore = false;
    apiClient<TaskListResponse>(`/api/tasks?status=${view}`)
      .then((body) => { if (!ignore) setData({ key, items: body.items }); })
      .catch((err) => { if (!ignore) setError({ key, message: err instanceof ApiError ? err.message : "Could not load your tasks." }); });
    return () => { ignore = true; };
  }, [view, key]);

  const loading = data?.key !== key && error?.key !== key;
  const items = data?.key === key ? data.items : [];

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold">My tasks</h1>
        <p className="text-sm text-muted-foreground">Tasks given to you or your role by onboarding and other modules. Overdue tasks come first.</p>
      </header>
      <Tabs value={view} onValueChange={(next) => setView(next as View)}>
        <TabsList>
          <TabsTrigger value="open">Open</TabsTrigger>
          <TabsTrigger value="done">Done</TabsTrigger>
        </TabsList>
      </Tabs>
      {loading ? (
        <LoadingState />
      ) : error?.key === key ? (
        <ErrorState message={error.message} onRetry={refresh} />
      ) : items.length === 0 ? (
        <EmptyState icon={ClipboardCheck} title={view === "open" ? "Nothing to do" : "No finished tasks yet"} description={view === "open" ? "New tasks appear here when a joining is confirmed." : undefined} />
      ) : (
        <ul className="flex flex-col gap-3" aria-label={view === "open" ? "Open tasks" : "Finished tasks"}>
          {items.map((task) => (
            <li key={task.id}>
              <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium">{task.title}</p>
                    <StatusBadge status={task.overdue ? "overdue" : task.status} label={task.overdue ? "Overdue" : task.status === "open" ? "Open" : task.status === "done" ? "Done" : "Cancelled"} />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {task.subject.name} · {task.subject.code}
                    {task.dueDate ? ` · due ${formatDay(task.dueDate)}` : ""}
                    {` · ${task.owner.label}`}
                    {task.owner.fallback ? " (assigned to HR — nobody else could take it)" : ""}
                  </p>
                  {task.description && <p className="mt-1 text-sm">{task.description}</p>}
                  {task.status === "done" && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      Done{task.completedBy ? ` by ${task.completedBy}` : ""}{task.completedAt ? ` on ${formatDay(task.completedAt.slice(0, 10))}` : ""}{task.note ? ` — ${task.note}` : ""}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 gap-2">
                  {task.link && task.status === "open" && (
                    <Link href={task.link} className={buttonVariants({ variant: "outline", size: "sm" })}>Open</Link>
                  )}
                  {task.canComplete && (
                    <Button size="sm" onClick={() => setCompleting(task)}>
                      <CheckCircle2 />Mark done
                    </Button>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <CompleteDialog task={completing} onClose={() => setCompleting(null)} onDone={refresh} />
    </div>
  );
}

function CompleteDialog({ task, onClose, onDone }: { task: TaskView | null; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const submit = async () => {
    if (!task) return;
    setWorking(true);
    try {
      await apiClient(`/api/tasks/${task.id}/complete`, { method: "POST", body: { note: note.trim() || null } });
      toast.success("Task done");
      setNote("");
      onClose();
      onDone();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not complete the task.");
    } finally {
      setWorking(false);
    }
  };
  return (
    <Dialog open={task !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark “{task?.title}” done</DialogTitle>
          <DialogDescription>For {task?.subject.name}. Add a note if it helps the next person.</DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm">
          Note (optional)
          <Textarea value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)} />
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={working}>Mark done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
