"use client";

import { useState } from "react";
import type { VariantProps } from "class-variance-authority";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiClient } from "@/lib/api-client";

export function SignOutButton({ variant = "outline", className }: { variant?: VariantProps<typeof buttonVariants>["variant"]; className?: string }) {
  const [isPending, setIsPending] = useState(false);

  async function handleSignOut() {
    setIsPending(true);
    try {
      await apiClient("/api/auth/logout", { method: "POST", skipAuthRetry: true });
    } finally {
      // A hard navigation (not router.push) so pressing Back can't restore a cached,
      // already-authenticated render of this page from the client router cache.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    }
  }

  return (
    <Button variant={variant} className={className} onClick={handleSignOut} disabled={isPending}>
      {isPending ? "Signing out…" : "Sign out"}
    </Button>
  );
}
