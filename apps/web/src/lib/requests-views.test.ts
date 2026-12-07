import { describe, expect, it } from "vitest";
import { formatSubmittedOn, initialRequestsView, requestsPageMode } from "./requests-views";

describe("/requests for the organization owner (decision OWN-1)", () => {
  const owner = requestsPageMode({ owner: true, employeeId: null });

  it("offers the approval inbox only: pending approvals and request history, no personal requests", () => {
    expect(owner.selfService).toBe(false);
    expect(owner.views).toEqual(["waiting", "history"]);
    expect(owner.labels.waiting).toBe("Pending approvals");
    expect(owner.labels.history).toBe("Request history");
  });

  it("decides from ownership, not from an employee link (the `study` owner's legacy link gives no self-service)", () => {
    expect(requestsPageMode({ owner: true, employeeId: "legacy-record" }).selfService).toBe(false);
  });

  it("a ?view=mine link opens the inbox for the owner", () => {
    expect(initialRequestsView(owner, "mine")).toBe("waiting");
    expect(initialRequestsView(owner, "history")).toBe("history");
  });
});

describe("/requests for employees", () => {
  it("an employee — an employee-linked Super Admin or HR Admin included — keeps personal requests", () => {
    const mode = requestsPageMode({ owner: false, employeeId: "emp-1" });
    expect(mode.selfService).toBe(true);
    expect(mode.views).toEqual(["waiting", "mine"]);
    expect(initialRequestsView(mode, "mine")).toBe("mine");
    expect(initialRequestsView(mode, "history")).toBe("waiting");
  });

  it("a login with no employee record has nothing to request a change to", () => {
    expect(requestsPageMode({ owner: false, employeeId: null }).selfService).toBe(false);
  });
});

describe("formatSubmittedOn", () => {
  it("uses the tenant's timezone, not the browser's", () => {
    // 20:00 UTC on 31 Dec is already 1 Jan in India.
    expect(formatSubmittedOn("2026-12-31T20:00:00.000Z", "Asia/Kolkata")).toBe("1 Jan 2027");
    expect(formatSubmittedOn("2026-12-31T20:00:00.000Z", "UTC")).toBe("31 Dec 2026");
  });
});
