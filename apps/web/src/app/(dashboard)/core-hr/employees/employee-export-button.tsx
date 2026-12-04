"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiDownload, ApiError } from "@/lib/api-client";

export function EmployeeExportButton({ search }: { search: string }) {
  const [loading, setLoading] = useState(false);

  async function download() {
    setLoading(true);
    try {
      const { blob, fileName } = await apiDownload(`/api/core-hr/employees/export?${search}`);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("Employee export downloaded");
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not export employees. Try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <Button variant="outline" onClick={download} disabled={loading} aria-busy={loading}>
      <Download /> {loading ? "Preparing export…" : "Export CSV"}
    </Button>
  );
}
