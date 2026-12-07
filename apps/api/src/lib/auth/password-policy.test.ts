import { describe, expect, it } from "vitest";
import {
  changePasswordSchema,
  newPasswordSchema,
  newPasswordSchemaFor,
  passwordMinLength,
  passwordPolicyIssue,
  passwordRequestSchemas,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  RELAXED_PASSWORD_MIN_LENGTH,
  resetPasswordSchema,
} from "@hrms/shared";

// PLT-002: the strong-password policy. One set of rules in @hrms/shared, used by the form and the server.
describe("PLT-002 password length", () => {
  it("rejects 11 characters and accepts 12", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(newPasswordSchema.safeParse("a".repeat(11)).success).toBe(false);
    expect(newPasswordSchema.safeParse("a".repeat(12)).success).toBe(true);
  });

  it("says how many characters are needed", () => {
    const result = newPasswordSchema.safeParse("short");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Use at least 12 characters");
  });

  it("refuses more than bcrypt can read (72 bytes) instead of silently ignoring the rest", () => {
    expect(newPasswordSchema.safeParse("a".repeat(PASSWORD_MAX_BYTES)).success).toBe(true);
    expect(newPasswordSchema.safeParse("a".repeat(PASSWORD_MAX_BYTES + 1)).success).toBe(false);
    // Bytes, not characters: 25 three-byte characters is 75 bytes.
    expect(newPasswordSchema.safeParse("€".repeat(25)).success).toBe(false);
  });

  it("asks for no composition tricks: a long lowercase passphrase is fine", () => {
    expect(newPasswordSchema.safeParse("correct horse battery staple").success).toBe(true);
    expect(passwordPolicyIssue("correct horse battery staple")).toBeNull();
  });
});

describe("PLT-002 password policy against the person and the obvious", () => {
  const context = { email: "priya.sharma@acme.in", name: "Priya Sharma" };

  it("rejects the person's own email, the part before the @, and their name — ignoring case, spaces and punctuation", () => {
    expect(passwordPolicyIssue("Priya.Sharma@ACME.in", context)).toMatch(/email address or name/);
    expect(passwordPolicyIssue("priya.sharma", context)).toMatch(/email address or name/);
    expect(passwordPolicyIssue("PRIYA  sharma", context)).toMatch(/email address or name/);
  });

  it("accepts a password that merely contains the name", () => {
    expect(passwordPolicyIssue("priya sharma loves tea 91", context)).toBeNull();
  });

  it("rejects one repeated character", () => {
    expect(passwordPolicyIssue("aaaaaaaaaaaa")).toMatch(/one character repeated/);
    expect(passwordPolicyIssue("1111-1111-1111")).toMatch(/one character repeated/);
  });

  it("rejects a well-known password however it is punctuated or capitalised", () => {
    expect(passwordPolicyIssue("Password12345")).toMatch(/too common/);
    expect(passwordPolicyIssue("pass-word 12345")).toMatch(/too common/);
    expect(passwordPolicyIssue("QWERTYUIOP12")).toMatch(/too common/);
  });

  it("does not need a context", () => {
    expect(passwordPolicyIssue("a perfectly unremarkable sentence")).toBeNull();
  });
});

describe("password policy modes (relaxed = local development only)", () => {
  it("strict is the production policy and the default request schemas", () => {
    expect(passwordMinLength("strict")).toBe(PASSWORD_MIN_LENGTH);
    expect(newPasswordSchemaFor("strict")).toBe(newPasswordSchema);
    expect(resetPasswordSchema.safeParse({ token: "t".repeat(64), password: "test" }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ currentPassword: "x", newPassword: "test" }).success).toBe(false);
  });

  it("relaxed needs 4 characters and nothing else, up to the same 72 bytes", () => {
    const schema = newPasswordSchemaFor("relaxed");
    expect(passwordMinLength("relaxed")).toBe(RELAXED_PASSWORD_MIN_LENGTH);
    expect(RELAXED_PASSWORD_MIN_LENGTH).toBe(4);
    expect(schema.safeParse("abc").success).toBe(false);
    expect(schema.safeParse("test").success).toBe(true);
    expect(schema.safeParse("a".repeat(PASSWORD_MAX_BYTES + 1)).success).toBe(false);
  });

  it("relaxed request bodies accept a four-character password and still need the token and current password", () => {
    const relaxed = passwordRequestSchemas("relaxed");
    expect(relaxed.resetPassword.safeParse({ token: "t".repeat(64), password: "test" }).success).toBe(true);
    expect(relaxed.acceptInvite.safeParse({ token: "t".repeat(64), password: "test" }).success).toBe(true);
    expect(relaxed.acceptInvite.safeParse({ token: "bad", password: "test" }).success).toBe(false);
    expect(relaxed.changePassword.safeParse({ currentPassword: "old!", newPassword: "test" }).success).toBe(true);
    expect(relaxed.changePassword.safeParse({ currentPassword: "", newPassword: "test" }).success).toBe(false);
    expect(relaxed.changePassword.safeParse({ currentPassword: "old!", newPassword: "abc" }).success).toBe(false);
  });
});
