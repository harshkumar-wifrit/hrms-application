import { beforeEach, describe, expect, it, vi } from "vitest";

const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }));
vi.mock("./notify.js", () => ({ notify: notifyMock }));

import { notifyRoleChange, summaryForActor, summaryForAffected, type RoleChangeNotice } from "./notify-role-change.js";
import type { TenantTransactionClient } from "../tenant-scope.js";

const notice = (overrides: Partial<RoleChangeNotice> = {}): RoleChangeNotice => ({
  tenantId: "tenant-a",
  userId: "u-asha",
  roleId: "r-hr",
  roleName: "HR Admin",
  action: "user_role.assign",
  actorUserId: "u-admin",
  reason: "Joined the HR team",
  ...overrides,
});

const people = [
  { id: "u-admin", name: null, email: "admin@example.com", employee: { name: "Priya Admin" } },
  { id: "u-asha", name: null, email: "asha@example.com", employee: { name: "Asha Rao" } },
];

const makeTx = (holders: { userId: string }[] = []) =>
  ({
    userRole: { findMany: vi.fn(async () => holders) },
    user: { findMany: vi.fn(async () => people) },
  }) as unknown as TenantTransactionClient & { userRole: { findMany: ReturnType<typeof vi.fn> } };

beforeEach(() => notifyMock.mockReset());

describe("NT-06 notifyRoleChange: the person whose access changed and the admin who changed it", () => {
  it("tells the affected user what happened and who did it, and tells the admin what they did", async () => {
    const tx = makeTx();

    await notifyRoleChange(tx, notice());

    expect(notifyMock).toHaveBeenCalledTimes(2);
    expect(notifyMock.mock.calls[0]).toEqual([
      tx,
      { tenantId: "tenant-a", type: "NT-06", recipients: ["u-asha"], data: { changeSummary: "The role “HR Admin” was assigned to you.", actorName: "Priya Admin" } },
    ]);
    expect(notifyMock.mock.calls[1]).toEqual([
      tx,
      { tenantId: "tenant-a", type: "NT-06", recipients: ["u-admin"], data: { changeSummary: "You assigned the role “HR Admin” to Asha Rao." } },
    ]);
  });

  it("never puts the reason in the notice — it stays on the audit row", async () => {
    await notifyRoleChange(makeTx(), notice({ reason: "Secret reason" }));
    expect(JSON.stringify(notifyMock.mock.calls)).not.toContain("Secret reason");
  });

  it("a change to a role tells every holder, and counts them for the admin", async () => {
    const tx = makeTx([{ userId: "u-asha" }, { userId: "u-asha" }, { userId: "u-ravi" }]);

    await notifyRoleChange(tx, notice({ userId: null, action: "role.update_grants" }));

    expect(tx.userRole.findMany).toHaveBeenCalledWith({ where: { roleId: "r-hr" }, select: { userId: true } });
    expect(notifyMock.mock.calls[0]![1].recipients).toEqual(["u-asha", "u-ravi"]);
    expect(notifyMock.mock.calls[1]![1].data.changeSummary).toBe("You changed the permissions of the role “HR Admin” (2 people hold it).");
  });

  it("an admin who also holds the role is told what they did, not that it changed for them", async () => {
    const tx = makeTx([{ userId: "u-admin" }, { userId: "u-asha" }]);

    await notifyRoleChange(tx, notice({ userId: null, action: "role.update_grants" }));

    expect(notifyMock.mock.calls[0]![1].recipients).toEqual(["u-asha"]);
    expect(notifyMock.mock.calls[1]![1].recipients).toEqual(["u-admin"]);
  });

  it("a new role has no holders, so only the admin hears of it", async () => {
    await notifyRoleChange(makeTx([]), notice({ userId: null, action: "role.clone" }));

    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock.mock.calls[0]![1]).toMatchObject({ recipients: ["u-admin"], data: { changeSummary: "You created the role “HR Admin”." } });
  });

  it("a main-role change names the person for the admin", async () => {
    await notifyRoleChange(makeTx(), notice({ roleId: null, roleName: "Manager", action: "user.role_change" }));

    expect(notifyMock.mock.calls[0]![1].data.changeSummary).toBe("Your main role was changed to “Manager”.");
    expect(notifyMock.mock.calls[1]![1].data.changeSummary).toBe("You changed Asha Rao’s main role to “Manager”.");
  });

  it("a role with no id and no user touches nobody but the admin", async () => {
    const tx = makeTx();
    await notifyRoleChange(tx, notice({ userId: null, roleId: null }));
    expect(tx.userRole.findMany).not.toHaveBeenCalled();
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });
});

describe("summaries", () => {
  it.each(["user_role.assign", "user_role.revoke", "user.role_change", "role.update_grants", "role.deactivate", "role.reactivate", "something.new"])(
    "%s has a sentence for the affected user and for the actor, naming the role",
    (action) => {
      expect(summaryForAffected({ action, roleName: "X" })).toContain("X");
      expect(summaryForActor({ action, roleName: "X" }, "Asha", 1)).toContain("X");
    },
  );

  it("counts holders with the right grammar", () => {
    expect(summaryForActor({ action: "role.deactivate", roleName: "X" }, "", 1)).toContain("1 person holds it");
    expect(summaryForActor({ action: "role.deactivate", roleName: "X" }, "", 0)).toContain("0 people hold it");
  });
});
