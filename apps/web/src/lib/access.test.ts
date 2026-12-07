import { describe, expect, it } from "vitest";
import { ModuleCode, Role, UserStatus, type PermissionKey, type PermissionScope, type Session } from "@hrms/shared";
import { can, hasAny, hasPermission, reachesOthers } from "./access";

function sessionWith(permissions: Partial<Record<PermissionKey, PermissionScope>>): Session {
  return {
    user: {
      id: "u1",
      name: "Person",
      email: "person@example.test",
      role: Role.Hr,
      status: UserStatus.Active,
      tenantId: "tenant-1",
      owner: false,
      employeeId: "emp-1",
      employeeName: "Person",
      employeeCode: "E-1",
      permissions,
      mfa: { enrolled: true, required: false, enrollmentRequired: false },
    },
    tenant: { id: "tenant-1", name: "Acme", slug: "acme", timezone: "Asia/Kolkata" },
    enabledModules: [ModuleCode.CoreHr],
  };
}

describe("can / hasPermission", () => {
  it("reads the scope straight off the session, and none for a permission it never got", () => {
    const session = sessionWith({ "employee:read": "team" });

    expect(can(session, "employee:read")).toBe("team");
    expect(can(session, "employee:write")).toBe("none");
    expect(hasPermission(session, "employee:read")).toBe(true);
    expect(hasPermission(session, "employee:write")).toBe(false);
  });
});

describe("reachesOthers", () => {
  it("is false for self and for none, true for anything wider", () => {
    const session = sessionWith({ "employee:read": "self", "org:manage": "all" });

    expect(reachesOthers(session, "employee:read")).toBe(false);
    expect(reachesOthers(session, "employee:write")).toBe(false);
    expect(reachesOthers(session, "org:manage")).toBe(true);
  });

  it("with no permission argument, asks whether the session reaches beyond itself for anything at all", () => {
    expect(reachesOthers(sessionWith({ "employee:read": "self", "attendance:read": "self" }))).toBe(false);
    expect(reachesOthers(sessionWith({}))).toBe(false);
    expect(reachesOthers(sessionWith({ "employee:read": "self", "leave:approve": "team" }))).toBe(true);
  });
});

describe("hasAny", () => {
  it("is true if the session holds at least one of the listed permissions", () => {
    const session = sessionWith({ "role:assign": "all" });

    expect(hasAny(session, ["settings:manage", "role:assign", "role:manage"])).toBe(true);
    expect(hasAny(session, ["settings:manage", "role:manage"])).toBe(false);
  });
});
