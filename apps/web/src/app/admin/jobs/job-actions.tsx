"use client";

import { useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { DeadJobItem } from "@hrms/shared";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { apiClient, ApiError } from "@/lib/api-client";

/**
 * Replay and Discard for one dead job. Replay is safe to repeat (the job just runs again), so it acts at once;
 * Discard deletes the job for good, so it asks first and stays open while the request runs, showing a failure in place.
 */
export function JobActions({ job, onChanged }: { job: DeadJobItem; onChanged: () => void }) {
  const [isReplaying, setIsReplaying] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);

  // Someone else replayed or discarded it first (409), or it is gone (404): say so and show the current list.
  const alreadyHandled = (err: unknown): boolean => err instanceof ApiError && (err.status === 404 || err.status === 409);

  async function handleReplay() {
    setIsReplaying(true);
    try {
      await apiClient(`/api/jobs/${job.id}/replay`, { method: "POST" });
      toast.success("Job queued again", { description: "A worker will pick it up shortly." });
    } catch (err) {
      if (alreadyHandled(err)) toast.error("This job is no longer in the dead-letter list.");
      else toast.error(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      setIsReplaying(false);
      onChanged();
    }
  }

  async function handleDiscard() {
    setDiscardError(null);
    setIsDiscarding(true);
    try {
      await apiClient(`/api/jobs/${job.id}/discard`, { method: "POST" });
      toast.success("Job discarded");
      setConfirmingDiscard(false);
      onChanged();
    } catch (err) {
      if (alreadyHandled(err)) {
        toast.error("This job is no longer in the dead-letter list.");
        setConfirmingDiscard(false);
        onChanged();
      } else {
        setDiscardError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsDiscarding(false);
    }
  }

  return (
    <div className="flex shrink-0 gap-2">
      <Button size="sm" variant="outline" onClick={handleReplay} disabled={isReplaying}>
        <RotateCcw /> {isReplaying ? "Replaying…" : "Replay"}
      </Button>
      <Button size="sm" variant="outline" onClick={() => setConfirmingDiscard(true)}>
        <Trash2 /> Discard
      </Button>

      {confirmingDiscard && (
        <AlertDialog open onOpenChange={(open) => !open && !isDiscarding && setConfirmingDiscard(false)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Discard this job?</AlertDialogTitle>
              <AlertDialogDescription>
                <span className="font-mono">{job.type}</span>
                {job.tenant ? ` for ${job.tenant.name}` : ""} is removed for good and will not run again. The audit log
                keeps a record that it was discarded and why it had failed.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {discardError && <p className="text-sm text-destructive">{discardError}</p>}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isDiscarding}>Cancel</AlertDialogCancel>
              <Button variant="destructive" onClick={handleDiscard} disabled={isDiscarding}>
                {isDiscarding ? "Discarding…" : "Discard job"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
