import { describe, expect, it, vi } from "vitest";

// Nothing here queries: the database side of the digest is proved against real Postgres (notifications-v2.int.test.ts).
vi.mock("../../lib/tenant-scope.js", () => ({ tenantTransaction: vi.fn(), getTenantContext: vi.fn() }));
vi.mock("../../lib/audit.js", () => ({ writeAudit: vi.fn(), SYSTEM_ACTOR: "system" }));
vi.mock("../../lib/notify/notify.js", () => ({ notify: vi.fn(), resolveUsersWithPermission: vi.fn() }));
vi.mock("../../jobs/enqueue.js", () => ({ enqueue: vi.fn() }));
vi.mock("../../lib/notify/email-provider.js", () => ({ getEmailProvider: vi.fn(), portalOrigin: () => "https://app.example.com", describeSendError: String, PermanentEmailError: class extends Error {} }));

import { buildItemList, digestSchedule, formatLocalDate, DIGEST_TICK_JOB_TYPE } from "./digest-job.js";

describe("spec 45: the daily digest's pieces", () => {
  it("lists each notice by its in-app title and a portal link — nothing else", () => {
    const list = buildItemList(
      [
        { title: "Work visa expires on 28 Dec 2026", link: "/core-hr/employees/e1?tab=documents" },
        { title: "Passport\nexpires   soon", link: null },
      ],
      "https://app.example.com",
    );
    expect(list).toBe(
      "• Work visa expires on 28 Dec 2026\n  https://app.example.com/core-hr/employees/e1?tab=documents\n• Passport expires soon\n  https://app.example.com/notifications",
    );
  });

  it("caps a very long title", () => {
    const list = buildItemList([{ title: "x".repeat(400), link: "/a" }], "https://app.example.com");
    expect(list.split("\n")[0]!.length).toBeLessThanOrEqual(202);
  });

  it("formats the tenant-local date as a calendar day, whatever the server's zone", () => {
    expect(formatLocalDate("2026-12-04")).toBe("4 Dec 2026");
  });

  it("is scheduled every 15 minutes in the tenant's own zone", () => {
    expect(digestSchedule("t1", "America/New_York")).toEqual({ tenantId: "t1", type: DIGEST_TICK_JOB_TYPE, cron: "*/15 * * * *", timezone: "America/New_York" });
  });
});
