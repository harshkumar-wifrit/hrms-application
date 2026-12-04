import { describe, expect, it, vi } from "vitest";
import { checkContactDuplicates, findContactDuplicates, maskPersonName, phoneKey } from "./employee-duplicates.js";

describe("maskPersonName (EMP-006: a match is named by code and a masked name)", () => {
  it("keeps the last word and cuts every other one to its initial", () => {
    expect(maskPersonName("Priya Sharma")).toBe("P**** Sharma");
    expect(maskPersonName("Asha Devi Rao")).toBe("A*** D*** Rao");
  });

  it("a single name keeps only its initial", () => {
    expect(maskPersonName("Madhu")).toBe("M****");
    expect(maskPersonName("A")).toBe("A*");
  });
});

describe("phoneKey", () => {
  it("compares on the last ten digits, so +91 and a leading 0 are the same number", () => {
    expect(phoneKey("+91 98450-12345")).toBe("9845012345");
    expect(phoneKey("098450 12345")).toBe("9845012345");
  });

  it("ignores a number too short to mean anything", () => {
    expect(phoneKey("123")).toBeNull();
    expect(phoneKey(null)).toBeNull();
  });
});

const txReturning = (rows: unknown[]) => ({ $queryRaw: vi.fn(async () => rows) });

describe("findContactDuplicates", () => {
  it("asks nothing when there is no phone or email to compare", async () => {
    const tx = txReturning([]);
    expect(await findContactDuplicates(tx as never, "t1", { employeeId: null, phone: "", emails: [null, ""] })).toEqual([]);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("names each match by code and masked name, with what matched", async () => {
    const tx = txReturning([{ code: "ACM-0087", name: "Priya Sharma", phoneMatch: true, emailMatch: false, personalEmailMatch: true }]);
    expect(await findContactDuplicates(tx as never, "t1", { employeeId: null, phone: "9845012345", emails: ["P@x.in"] })).toEqual([
      { code: "ACM-0087", maskedName: "P**** Sharma", matchedOn: ["phone", "personalEmail"] },
    ]);
  });
});

describe("checkContactDuplicates", () => {
  const match = { code: "ACM-0087", name: "Priya Sharma", phoneMatch: true, emailMatch: false, personalEmailMatch: false };

  it("refuses with 409 DUPLICATE_SUSPECTED and the masked matches when not acknowledged", async () => {
    const tx = txReturning([match]);
    await expect(
      checkContactDuplicates(tx as never, "t1", { employeeId: null, phone: "9845012345", emails: [] }, { acknowledgeDuplicate: false, duplicateReason: null }),
    ).rejects.toMatchObject({
      status: 409,
      code: "DUPLICATE_SUSPECTED",
      details: { matches: [{ code: "ACM-0087", maskedName: "P**** Sharma", matchedOn: ["phone"] }] },
      message: expect.stringContaining("ACM-0087, P**** Sharma"),
    });
  });

  it("needs a reason with the acknowledgement", async () => {
    const tx = txReturning([match]);
    await expect(
      checkContactDuplicates(tx as never, "t1", { employeeId: null, phone: "9845012345", emails: [] }, { acknowledgeDuplicate: true, duplicateReason: null }),
    ).rejects.toMatchObject({ status: 400, field: "duplicateReason" });
  });

  it("returns the reason and the codes when acknowledged, and null when nothing matched", async () => {
    expect(
      await checkContactDuplicates(
        txReturning([match]) as never,
        "t1",
        { employeeId: null, phone: "9845012345", emails: [] },
        { acknowledgeDuplicate: true, duplicateReason: "Shared family phone" },
      ),
    ).toEqual({ reason: "Shared family phone", codes: "ACM-0087" });

    expect(
      await checkContactDuplicates(txReturning([]) as never, "t1", { employeeId: null, phone: "9845012345", emails: [] }, { acknowledgeDuplicate: false, duplicateReason: null }),
    ).toBeNull();
  });
});
