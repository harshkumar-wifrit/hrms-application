"use client";

import { useState } from "react";
import { toast } from "sonner";
import type { SettingsUser, SettingsUserResponse } from "@hrms/shared";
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

/** Confirm, then disable. The dialog stays open while the request runs so a failure is shown in place. */
export function DisableUserDialog({
  user,
  onClose,
  onSaved,
}: {
  user: SettingsUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleDisable() {
    setError(null);
    setIsSubmitting(true);

    try {
      await apiClient<SettingsUserResponse>(`/api/settings/users/${user.id}/disable`, { method: "POST" });
      toast.success(`${user.name} was disabled`, { description: "Their sessions were ended." });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        toast.error("This user no longer exists.");
        onSaved();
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
          <AlertDialogTitle>Disable {user.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            They are signed out everywhere straight away and can no longer sign in. Their employee record, if they have
            one, is not affected.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting}>Cancel</AlertDialogCancel>
          <Button variant="destructive" onClick={handleDisable} disabled={isSubmitting}>
            {isSubmitting ? "Disabling…" : "Disable user"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
