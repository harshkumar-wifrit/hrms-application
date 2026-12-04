"use client";

import { useState, type FormEvent } from "react";
import { TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import {
  registerDeviceSchema,
  updateDeviceSchema,
  type DeviceListItem,
  type DeviceResponse,
  type TenantListItem,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiClient, ApiError } from "@/lib/api-client";

type Field = "serialNumber" | "label" | "model" | "tenantId";
type FieldErrors = Partial<Record<Field, string>>;

const FIELDS: Field[] = ["serialNumber", "label", "model", "tenantId"];

const isField = (value: unknown): value is Field => FIELDS.some((field) => field === value);

/**
 * Register a device (no `device`) or edit one (`device`). Mounted fresh each time it opens, so its
 * state always starts from the props. `initialSerial` pre-fills the register form from the Unknown
 * SN tab. Four fields, so a Dialog rather than a Sheet (coding-standards' cap).
 */
export function DeviceDialog({
  device,
  initialSerial,
  tenants,
  onClose,
  onSaved,
}: {
  device: DeviceListItem | null;
  initialSerial?: string;
  tenants: TenantListItem[] | null;
  onClose: () => void;
  onSaved: (saved: DeviceListItem) => void;
}) {
  const [serialNumber, setSerialNumber] = useState(device?.serialNumber ?? initialSerial ?? "");
  const [label, setLabel] = useState(device?.label ?? "");
  const [model, setModel] = useState(device?.model ?? "");
  const [tenantId, setTenantId] = useState(device?.tenant?.id ?? "");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const isEdit = device !== null;
  const originalTenantId = device?.tenant?.id ?? "";
  const isReassigning = isEdit && tenantId !== "" && tenantId !== originalTenantId;
  const tenantName = (id: string) => tenants?.find((tenant) => tenant.id === id)?.name;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const parsed = isEdit
      ? updateDeviceSchema.safeParse({ label, model, tenantId })
      : registerDeviceSchema.safeParse({ serialNumber, label, model, tenantId });

    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (isField(key)) errors[key] ??= issue.message;
      }
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = isEdit
        ? await apiClient<DeviceResponse>(`/api/devices/${device.id}`, { method: "PATCH", body: parsed.data })
        : await apiClient<DeviceResponse>("/api/devices", { method: "POST", body: parsed.data });

      if (isEdit) {
        toast.success(isReassigning ? "Device reassigned" : "Device updated", {
          description: isReassigning
            ? `${response.item.serialNumber} now reports to ${response.item.tenant?.name}. Past punches stay with ${device.tenant?.name ?? "their original tenant"}.`
            : response.item.serialNumber,
        });
      } else {
        toast.success("Device registered", {
          description: `${response.item.serialNumber} → ${response.item.tenant?.name}. Punches will be accepted on its next upload.`,
        });
      }
      onSaved(response.item);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "VALIDATION_ERROR" && isField(err.field)) {
        setFieldErrors({ [err.field]: err.message });
      } else {
        setFormError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle>{isEdit ? "Edit device" : "Register device"}</DialogTitle>
            <DialogDescription>
              {isEdit
                ? "The serial number identifies the machine and can't be changed."
                : "Links a serial number to one tenant. Its punches are accepted once registered."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <label htmlFor="d-serial" className="text-sm font-medium">
              Serial number
            </label>
            <Input
              id="d-serial"
              className="font-mono"
              value={serialNumber}
              onChange={(event) => setSerialNumber(event.target.value)}
              readOnly={isEdit}
              disabled={isEdit}
              autoFocus={!isEdit}
              aria-invalid={Boolean(fieldErrors.serialNumber)}
              aria-describedby={fieldErrors.serialNumber ? "d-serial-error" : undefined}
            />
            {fieldErrors.serialNumber ? (
              <p id="d-serial-error" className="text-xs text-destructive">
                {fieldErrors.serialNumber}
              </p>
            ) : (
              !isEdit && <p className="text-xs text-muted-foreground">Unique across the platform. Stored in upper case.</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="d-tenant" className="text-sm font-medium">
              Tenant
            </label>
            <Select value={tenantId} onValueChange={(value) => setTenantId(value ?? "")} disabled={!tenants}>
              <SelectTrigger id="d-tenant" className="w-full" aria-invalid={Boolean(fieldErrors.tenantId)}>
                <SelectValue>
                  {(value: string) => (value ? (tenantName(value) ?? "Unknown tenant") : "Choose a tenant")}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(tenants ?? []).map((tenant) => (
                  <SelectItem key={tenant.id} value={tenant.id}>
                    {tenant.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldErrors.tenantId && <p className="text-xs text-destructive">{fieldErrors.tenantId}</p>}
          </div>

          {isReassigning && (
            <div className="flex gap-2 rounded-lg border border-warning/30 bg-warning-soft p-3 text-sm text-warning">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <p>
                This sends every new punch from this machine to {tenantName(tenantId)} instead of{" "}
                {device?.tenant?.name ?? "its current tenant"}. Punches already received keep their original tenant. The
                change is recorded in the audit log.
              </p>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="d-label" className="text-sm font-medium">
                Label
              </label>
              <Input
                id="d-label"
                placeholder="Gate-2"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                aria-invalid={Boolean(fieldErrors.label)}
              />
              {fieldErrors.label && <p className="text-xs text-destructive">{fieldErrors.label}</p>}
            </div>
            <div className="space-y-1.5">
              <label htmlFor="d-model" className="text-sm font-medium">
                Model
              </label>
              <Input
                id="d-model"
                placeholder="ZKTeco K40"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                aria-invalid={Boolean(fieldErrors.model)}
              />
              {fieldErrors.model && <p className="text-xs text-destructive">{fieldErrors.model}</p>}
            </div>
          </div>

          {formError && <p className="text-sm text-destructive">{formError}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting
                ? isEdit
                  ? "Saving…"
                  : "Registering…"
                : isReassigning
                  ? "Reassign device"
                  : isEdit
                    ? "Save"
                    : "Register"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
