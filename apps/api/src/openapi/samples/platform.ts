// The platform console (`platform_admin` only): health checks, tenants and their module subscriptions, the platform's
// own admins, the biometric device registry and the background-job queue. None of these answers carries a tenant's HR
// content — counts, statuses and names only. Job types are the ones `jobs/handlers.ts` registers.
import type { ResponseSample } from "../response-samples.js";
import { apiError } from "./errors.js";
import { cuid, OTHER_TENANTS, PLATFORM_ADMINS, TENANT } from "./world.js";

const acmeRef = { id: TENANT.id, name: TENANT.name };
const NOT_DEAD = "Only a dead job can be replayed or discarded — this one has moved on";

/** A device as the registry lists it. `health` is derived from `lastSeenAt` (online < 15 min, stale < 24 h). */
const DEVICES = {
  mainGate: {
    id: cuid("device:main-gate"),
    serialNumber: "CQZ7224560321",
    label: "Main gate reader",
    model: "FR-200 face reader",
    tenant: acmeRef,
    lastSeenAt: "2026-12-02T04:58:12.000Z",
    health: "online",
    status: "active",
  },
  puneLobby: {
    id: cuid("device:pune-lobby"),
    serialNumber: "CQZ7224560388",
    label: "Pune lobby",
    model: "FR-200 face reader",
    tenant: acmeRef,
    lastSeenAt: "2026-12-01T17:31:40.000Z",
    health: "stale",
    status: "active",
  },
} as const;

export const PLATFORM_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  // ─── Health ─────────────────────────────────────────────────────────────────────────────────────

  "system.workerHealth": {
    200: { example: { status: "ok", lastTickAt: "2026-12-02T05:01:30.000Z", workers: 1, queue: { waiting: 3, running: 1, dead: 2 } } },
    503: {
      examples: {
        down: {
          summary: "No worker has ticked in the last 3 minutes",
          value: { status: "down", lastTickAt: "2026-12-02T04:41:08.000Z", workers: 0, queue: { waiting: 47, running: 0, dead: 2 } },
        },
        unavailable: { summary: "The check itself failed (the database could not be read)", value: { status: "unavailable" } },
      },
    },
  },

  // ─── Tenants ────────────────────────────────────────────────────────────────────────────────────

  "tenants.list": {
    200: {
      example: {
        items: [
          { id: OTHER_TENANTS.bluepeak.id, name: OTHER_TENANTS.bluepeak.name, slug: OTHER_TENANTS.bluepeak.slug, status: "trial", employeeCount: 0, activeModuleCount: 1, subscriptionStatus: "active", createdAt: "2026-11-25T09:40:00.000Z" },
          { id: OTHER_TENANTS.northwind.id, name: OTHER_TENANTS.northwind.name, slug: OTHER_TENANTS.northwind.slug, status: "suspended", employeeCount: 58, activeModuleCount: 0, subscriptionStatus: "suspended", createdAt: "2026-06-15T10:12:00.000Z" },
          { id: TENANT.id, name: TENANT.name, slug: TENANT.slug, status: "active", employeeCount: 142, activeModuleCount: 2, subscriptionStatus: "active", createdAt: TENANT.createdAt },
        ],
      },
    },
  },

  "tenants.create": {
    201: { example: { ok: true, tenant: { id: TENANT.id, slug: TENANT.slug } } },
  },

  "tenants.get": {
    200: {
      example: {
        tenant: {
          id: TENANT.id,
          name: TENANT.name,
          slug: TENANT.slug,
          status: "active",
          timezone: TENANT.timezone,
          createdAt: TENANT.createdAt,
          counts: { employees: 142, users: 37, devices: 2, activeModules: 2 },
          modules: [
            {
              moduleCode: "core_hr",
              moduleName: "Core HR",
              plan: "Standard",
              price: 120,
              billingBasis: "per_employee_month",
              seatLimit: 150,
              seatsUsed: 142,
              startsAt: "2026-04-01T00:00:00.000Z",
              endsAt: "2027-03-31T23:59:59.000Z",
              graceDays: 15,
              storedStatus: "active",
              effectiveStatus: "active",
              graceDaysLeft: 15,
            },
            {
              moduleCode: "ess",
              moduleName: "Employee Self-Service",
              plan: "Standard",
              price: 15000,
              billingBasis: "flat_month",
              seatLimit: null,
              seatsUsed: 142,
              startsAt: "2026-04-01T00:00:00.000Z",
              endsAt: "2027-03-31T23:59:59.000Z",
              graceDays: 15,
              storedStatus: "active",
              effectiveStatus: "active",
              graceDaysLeft: 15,
            },
            {
              moduleCode: "attendance",
              moduleName: "Attendance",
              plan: null,
              price: null,
              billingBasis: "per_employee_month",
              seatLimit: 150,
              seatsUsed: 142,
              startsAt: "2026-04-01T00:00:00.000Z",
              endsAt: "2026-10-31T23:59:59.000Z",
              graceDays: 7,
              storedStatus: "suspended",
              effectiveStatus: "suspended",
              graceDaysLeft: 0,
            },
          ],
        },
      },
    },
  },

  // ─── Platform admins ────────────────────────────────────────────────────────────────────────────

  "platformAdmins.list": {
    200: {
      example: {
        items: [
          { id: PLATFORM_ADMINS.meera.id, email: PLATFORM_ADMINS.meera.email, name: PLATFORM_ADMINS.meera.name, status: "active", lastSignIn: "2026-12-02T03:55:10.000Z", mfaEnrolled: true },
          { id: PLATFORM_ADMINS.arjun.id, email: PLATFORM_ADMINS.arjun.email, name: PLATFORM_ADMINS.arjun.name, status: "active", lastSignIn: null, mfaEnrolled: false },
        ],
      },
    },
  },
  "platformAdmins.resetMfa": {
    409: {
      examples: {
        ownAccount: { summary: "You cannot reset your own two-factor authentication", value: apiError("CONFLICT", "You can't reset your own two-factor authentication. Ask another platform admin to do it.") },
        noFactor: { summary: "The admin has no factor to reset", value: apiError("CONFLICT", "This person has no two-factor authentication to reset") },
      },
    },
  },

  // ─── Devices ────────────────────────────────────────────────────────────────────────────────────

  "devices.list": {
    200: {
      example: {
        items: [
          DEVICES.mainGate,
          DEVICES.puneLobby,
          { id: cuid("device:spare"), serialNumber: "CQZ7224560402", label: null, model: null, tenant: null, lastSeenAt: null, health: "offline", status: "inactive" },
        ],
        total: 3,
      },
    },
  },
  "devices.listUnknown": {
    200: {
      example: {
        items: [
          { serialNumber: "CQZ7224560917", lastIp: "203.0.113.58", hitCount: 214, firstSeenAt: "2026-11-29T02:10:44.000Z", lastSeenAt: "2026-12-02T04:59:01.000Z" },
          { serialNumber: "BJ2X19083344", lastIp: null, hitCount: 3, firstSeenAt: "2026-11-30T11:02:19.000Z", lastSeenAt: "2026-11-30T11:04:52.000Z" },
        ],
      },
    },
  },
  "devices.register": {
    201: {
      examples: {
        registered: {
          summary: "Registered to a tenant. A device that has not connected yet is `offline` until its first punch upload",
          value: { item: { ...DEVICES.mainGate, lastSeenAt: null, health: "offline" } },
        },
      },
    },
  },
  "devices.update": {
    200: { example: { item: { ...DEVICES.puneLobby, label: "Pune lobby (left turnstile)" } } },
  },

  // ─── Jobs ───────────────────────────────────────────────────────────────────────────────────────

  "jobs.summary": {
    200: {
      example: {
        byStatus: { queued: 3, running: 1, succeeded: 18432, failed: 1, dead: 2 },
        byType: [
          { type: "approvals.delegation-end", counts: { queued: 0, running: 0, succeeded: 61, failed: 0, dead: 0 }, total: 61 },
          { type: "approvals.sla-scan", counts: { queued: 1, running: 0, succeeded: 2920, failed: 0, dead: 0 }, total: 2921 },
          { type: "core-hr.import.commit", counts: { queued: 0, running: 0, succeeded: 12, failed: 0, dead: 1 }, total: 13 },
          { type: "core-hr.import.validate", counts: { queued: 0, running: 1, succeeded: 14, failed: 0, dead: 0 }, total: 15 },
          { type: "documents.scan", counts: { queued: 1, running: 0, succeeded: 1204, failed: 0, dead: 0 }, total: 1205 },
          { type: "notification.email", counts: { queued: 1, running: 0, succeeded: 14221, failed: 1, dead: 1 }, total: 14224 },
        ],
      },
    },
  },
  "jobs.listDead": {
    200: {
      example: {
        items: [
          {
            id: cuid("job:email-dead"),
            type: "notification.email",
            tenant: acmeRef,
            attempts: 5,
            maxAttempts: 5,
            lastError: "SMTP 421 4.7.0 Try again later, closing connection",
            createdAt: "2026-12-01T09:14:58.000Z",
            finishedAt: "2026-12-01T10:47:03.000Z",
          },
          {
            id: cuid("job:import-dead"),
            type: "core-hr.import.commit",
            tenant: acmeRef,
            attempts: 3,
            maxAttempts: 3,
            lastError: "Transaction timed out after 480000 ms",
            createdAt: "2026-11-28T06:02:11.000Z",
            finishedAt: "2026-11-28T06:31:40.000Z",
          },
        ],
        total: 2,
        page: 1,
        pageSize: 25,
      },
    },
  },
  "jobs.replay": {
    409: { examples: { notDead: { summary: "The job is no longer dead (already replayed or discarded)", value: apiError("CONFLICT", NOT_DEAD) } } },
  },
  "jobs.discard": {
    409: { examples: { notDead: { summary: "The job is no longer dead (already replayed or discarded)", value: apiError("CONFLICT", NOT_DEAD) } } },
  },
};
