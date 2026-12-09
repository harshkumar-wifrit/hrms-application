"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  branchCreateSchema,
  branchEditSchema,
  type BranchFormInput,
  type BranchItem,
  type LegalEntityItem,
} from "@hrms/shared";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiClient } from "@/lib/api-client";
import { Field } from "../../settings/field";
import { classifySubmitFailure, OrgUnitDialog } from "./org-unit-dialog";

type FieldName = "legalEntityId" | "name" | "code" | "address" | "latitude" | "longitude" | "geofenceRadiusMeters" | "maxAccuracyMeters";
type FieldErrors = Partial<Record<FieldName, string>>;

const isFieldName = (value: string): value is FieldName =>
  value === "legalEntityId" || value === "name" || value === "code" || value === "address" || value === "latitude" || value === "longitude" || value === "geofenceRadiusMeters" || value === "maxAccuracyMeters";

const BASE_PATH = "/api/core-hr/branches";

/**
 * Add (no `item`) or edit (`item`). Four fields, so a Dialog. The legal entity is chosen once, when the
 * branch is created — employees are attached to the pair, so it is shown but not editable afterwards.
 */
export function BranchDialog({
  item,
  entities,
  onClose,
  onSaved,
  onGone,
}: {
  item: BranchItem | null;
  /** Active legal entities the branch can be created under. */
  entities: LegalEntityItem[];
  onClose: () => void;
  onSaved: (saved: BranchItem) => void;
  onGone: () => void;
}) {
  // A company with a single entity doesn't need to be asked.
  const [legalEntityId, setLegalEntityId] = useState(item?.legalEntity.id ?? (entities.length === 1 ? entities[0]!.id : ""));
  const [name, setName] = useState(item?.name ?? "");
  const [code, setCode] = useState(item?.code ?? "");
  const [address, setAddress] = useState(item?.address ?? "");
  const [latitude, setLatitude] = useState(item?.latitude?.toString() ?? "");
  const [longitude, setLongitude] = useState(item?.longitude?.toString() ?? "");
  const [geofenceRadiusMeters, setGeofenceRadiusMeters] = useState(item?.geofenceRadiusMeters?.toString() ?? "");
  const [maxAccuracyMeters, setMaxAccuracyMeters] = useState(item?.maxAccuracyMeters?.toString() ?? "100");
  const [locationError, setLocationError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const input: BranchFormInput = { legalEntityId, name, code, address,
      latitude: latitude.trim() === "" ? null : Number(latitude),
      longitude: longitude.trim() === "" ? null : Number(longitude),
      geofenceRadiusMeters: geofenceRadiusMeters.trim() === "" ? null : Number(geofenceRadiusMeters), maxAccuracyMeters: Number(maxAccuracyMeters) };
    const parsed = item ? branchEditSchema.safeParse(input) : branchCreateSchema.safeParse(input);
    if (!parsed.success) {
      const errors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === "string" && isFieldName(key)) errors[key] ??= issue.message;
      }
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = item
        ? await apiClient<{ item: BranchItem }>(`${BASE_PATH}/${item.id}`, { method: "PATCH", body: parsed.data })
        : await apiClient<{ item: BranchItem }>(BASE_PATH, { method: "POST", body: parsed.data });
      toast.success(item ? "Branch updated" : "Branch added", { description: "Change recorded in the audit log." });
      onSaved(response.item);
      onClose();
    } catch (err) {
      const failure = classifySubmitFailure(err);
      if (failure.kind === "field" && isFieldName(failure.field)) {
        setFieldErrors({ [failure.field]: failure.message });
      } else if (failure.kind === "gone") {
        toast.error("This branch no longer exists.");
        onGone();
        onClose();
      } else {
        setFormError(failure.kind === "form" ? failure.message : "Check the form and try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <OrgUnitDialog
      title={item ? "Edit branch" : "Add branch"}
      description="A location of one legal entity."
      formError={formError}
      isSubmitting={isSubmitting}
      onClose={onClose}
      onSubmit={handleSubmit}
    >
      {item ? (
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Legal entity</p>
          <p className="text-sm text-muted-foreground">{item.legalEntity.name}</p>
        </div>
      ) : (
        <Field id="br-entity" label="Legal entity" error={fieldErrors.legalEntityId}>
          <Select value={legalEntityId} onValueChange={(next) => setLegalEntityId(String(next))}>
            <SelectTrigger id="br-entity" className="w-full" aria-invalid={Boolean(fieldErrors.legalEntityId)}>
              <SelectValue>
                {(value: string) => entities.find((entity) => entity.id === value)?.name ?? "Select a legal entity"}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {entities.map((entity) => (
                <SelectItem key={entity.id} value={entity.id}>
                  {entity.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}

      <div className="grid grid-cols-3 gap-3">
        <Field id="br-name" label="Name" hint="Unique within the entity." error={fieldErrors.name} className="col-span-2 space-y-1.5">
          <Input
            id="br-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={fieldErrors.name ? "br-name-error" : undefined}
            autoFocus
          />
        </Field>
        <Field id="br-code" label="Code" error={fieldErrors.code}>
          <Input
            id="br-code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            aria-invalid={Boolean(fieldErrors.code)}
            aria-describedby={fieldErrors.code ? "br-code-error" : undefined}
            className="font-mono"
          />
        </Field>
      </div>

      <Field id="br-address" label="Address" error={fieldErrors.address}>
        <Textarea
          id="br-address"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          rows={2}
          aria-invalid={Boolean(fieldErrors.address)}
          aria-describedby={fieldErrors.address ? "br-address-error" : undefined}
        />
      </Field>
      <fieldset className="space-y-3 rounded-lg border p-3">
        <legend className="px-1 text-sm font-semibold">Punch location check</legend>
        <p className="text-xs text-muted-foreground">A branch location is used only when the company enables location capture and the employee policy permits it.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="br-latitude" label="Latitude" error={fieldErrors.latitude}><Input id="br-latitude" type="number" step="any" min={-90} max={90} value={latitude} onChange={(event) => setLatitude(event.target.value)} /></Field>
          <Field id="br-longitude" label="Longitude" error={fieldErrors.longitude}><Input id="br-longitude" type="number" step="any" min={-180} max={180} value={longitude} onChange={(event) => setLongitude(event.target.value)} /></Field>
          <Field id="br-radius" label="Radius (metres)" error={fieldErrors.geofenceRadiusMeters}><Input id="br-radius" type="number" min={1} step="any" value={geofenceRadiusMeters} onChange={(event) => setGeofenceRadiusMeters(event.target.value)} /></Field>
          <Field id="br-accuracy" label="Maximum GPS uncertainty (metres)" error={fieldErrors.maxAccuracyMeters}><Input id="br-accuracy" type="number" min={1} step="any" value={maxAccuracyMeters} onChange={(event) => setMaxAccuracyMeters(event.target.value)} /></Field>
        </div>
        <button type="button" className="text-sm font-medium text-primary underline" onClick={() => {
          setLocationError(null);
          if (!navigator.geolocation) { setLocationError("Location is unavailable in this browser."); return; }
          navigator.geolocation.getCurrentPosition(
            ({ coords }) => { setLatitude(String(coords.latitude)); setLongitude(String(coords.longitude)); },
            (error) => setLocationError(error.code === 1 ? "Location permission was denied." : "Your current location is unavailable."),
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
          );
        }}>Use my current location</button>
        {locationError && <p role="alert" className="text-sm text-destructive">{locationError}</p>}
      </fieldset>
    </OrgUnitDialog>
  );
}
