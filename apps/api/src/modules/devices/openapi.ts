import { z } from "zod";
import { deviceListQuerySchema, registerDeviceSchema, updateDeviceSchema } from "@hrms/shared";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, itemsOf, row } from "../../openapi/common.js";

// A platform route, so `tenantId` here names the tenant a device is registered to — it is the thing being
// edited, not the caller's tenant. Tenant routes never take one (openapi.test.ts enforces it).
const device = row({
  id: z.string(),
  serialNumber: z.string(),
  label: z.string().nullable(),
  model: z.string().nullable(),
  tenant: z.object({ id: z.string(), name: z.string() }).nullable(),
  lastSeenAt: isoTimestamp.nullable(),
  health: z.enum(["online", "stale", "offline"]).describe("Derived from `lastSeenAt`: online under 15 minutes, stale under 24 hours."),
  status: z.string(),
});

describeRoute({
  method: "get",
  path: "/api/devices",
  operationId: "devices.list",
  summary: "Registered devices",
  description: "`total` counts every registered device, ignoring the filters.",
  tag: "devices",
  guard: { kind: "platform" },
  request: { query: deviceListQuerySchema },
  responses: { 200: { description: "Devices.", schema: z.object({ items: z.array(device), total: z.number().int() }) } },
});

describeRoute({
  method: "get",
  path: "/api/devices/unknown",
  operationId: "devices.listUnknown",
  summary: "Serial numbers that tried to connect but are not registered",
  description: "A serial that has since been registered is left out.",
  tag: "devices",
  guard: { kind: "platform" },
  responses: {
    200: {
      description: "Unknown serials, most recently seen first.",
      schema: itemsOf(
        row({
          serialNumber: z.string(),
          lastIp: z.string().nullable(),
          hitCount: z.number().int(),
          firstSeenAt: isoTimestamp,
          lastSeenAt: isoTimestamp,
        }),
      ),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/devices",
  operationId: "devices.register",
  summary: "Register a device to a tenant",
  description:
    "The serial is stored trimmed and upper-cased; a duplicate is a 400 on `serialNumber`. One transaction creates the " +
    "device, removes its unknown-serial row and writes the audit row.",
  tag: "devices",
  guard: { kind: "platform" },
  request: { body: registerDeviceSchema },
  responses: { 201: { description: "Registered.", schema: itemOf(device) } },
});

describeRoute({
  method: "patch",
  path: "/api/devices/:id",
  operationId: "devices.update",
  summary: "Edit or reassign a device",
  description:
    "Label, model and tenant. Changing the tenant is audited as its own action and does not touch past punches, which keep their original tenant.",
  tag: "devices",
  guard: { kind: "platform" },
  request: { params: { id: "Device id" }, body: updateDeviceSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(device) } },
});
