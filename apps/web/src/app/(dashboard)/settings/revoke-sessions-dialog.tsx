"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { SettingsUser } from "@hrms/shared";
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

/** Confirm, then sign the user out of every device. They are not disabled: they can sign in again straight away. */
export function RevokeSessionsDialog({ user, onClose }: { user: SettingsUser; onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleRevoke() {
    setError(null);
    setIsSubmitting(true);

    try {
      const result = await apiClient<{ revoked: number }>(`/api/settings/users/${user.id}/sessions`, { method: "DELETE" });
      toast.success(`${user.name} was signed out`, {
        description: result.revoked === 0 ? "They had no active sessions." : `${result.revoked} ${result.revoked === 1 ? "session was" : "sessions were"} ended.`,
      });
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This user no longer exists.");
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
          <AlertDialogTitle>Sign {user.name} out everywhere?</AlertDialogTitle>
          <AlertDialogDescription>
            Every device they are signed in on is signed out on its next request. Their account stays active, so they can sign in
            again — use this for a lost laptop or a session you do not trust.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting}>Cancel</AlertDialogCancel>
          <Button onClick={handleRevoke} disabled={isSubmitting}>
            {isSubmitting ? "Signing out…" : "Sign out everywhere"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
