import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN = "http://localhost:3000,https://app.example.com";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

const { sendMail, createTransport } = vi.hoisted(() => {
  const sendMail = vi.fn();
  return { sendMail, createTransport: vi.fn(() => ({ sendMail })) };
});
vi.mock("nodemailer", () => ({ default: { createTransport } }));

import {
  describeSendError,
  getEmailProvider,
  isPermanentSmtpFailure,
  LogEmailProvider,
  maskEmail,
  PermanentEmailError,
  portalOrigin,
  setEmailProvider,
  SmtpEmailProvider,
} from "./email-provider.js";

describe("maskEmail", () => {
  it("keeps the first letter and the domain", () => {
    expect(maskEmail("asha.rao@example.com")).toBe("a***@example.com");
  });

  it("masks something that is not an address entirely", () => {
    expect(maskEmail("not-an-address")).toBe("***");
    expect(maskEmail("@example.com")).toBe("***");
  });
});

describe("LogEmailProvider (development and test)", () => {
  it("writes one redacted line — masked recipient, subject, size, never the body — and reports a message id", async () => {
    const lines: string[] = [];
    const provider = new LogEmailProvider((line) => lines.push(line));

    const sent = await provider.send({ to: "asha.rao@example.com", subject: "Leave approved", text: "Hello Asha, open https://x.example/secret-link" });

    expect(sent.providerMessageId).toMatch(/^log-/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("a***@example.com");
    expect(lines[0]).toContain("Leave approved");
    expect(lines[0]).not.toContain("asha.rao");
    expect(lines[0]).not.toContain("secret-link");
    expect(lines[0]).not.toContain("Hello Asha");
  });

  it("gives each message its own id", async () => {
    const provider = new LogEmailProvider(() => undefined);
    const message = { to: "a@example.com", subject: "s", text: "t" };
    expect((await provider.send(message)).providerMessageId).not.toBe((await provider.send(message)).providerMessageId);
  });
});

describe("SmtpEmailProvider", () => {
  beforeEach(() => {
    sendMail.mockReset();
    createTransport.mockClear();
  });

  it("connects with the configured URL once and sends from the configured address", async () => {
    sendMail.mockResolvedValue({ messageId: "<abc@mail>" });
    const provider = new SmtpEmailProvider("smtp://user:secret@mail.example.com:587", "HRMS <no-reply@example.com>");

    expect(await provider.send({ to: "a@example.com", subject: "S", text: "T" })).toEqual({ providerMessageId: "<abc@mail>" });
    await provider.send({ to: "b@example.com", subject: "S", text: "T" });

    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith("smtp://user:secret@mail.example.com:587");
    expect(sendMail).toHaveBeenCalledWith({ from: "HRMS <no-reply@example.com>", to: "a@example.com", subject: "S", text: "T" });
  });

  it("a rejected recipient with a 5xx reply is a permanent failure", async () => {
    sendMail.mockRejectedValue(Object.assign(new Error("Recipient rejected"), { responseCode: 550, rejected: ["a@example.com"], response: "550 5.1.1 No such user" }));
    const provider = new SmtpEmailProvider("smtp://x", "from@example.com");

    const error = await provider.send({ to: "a@example.com", subject: "S", text: "T" }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(PermanentEmailError);
    expect((error as Error).message).toBe("550 5.1.1 No such user");
  });

  it("a timeout, a 4xx and a refused login are transient: they retry", async () => {
    const provider = new SmtpEmailProvider("smtp://x", "from@example.com");
    for (const failure of [
      Object.assign(new Error("Connection timeout"), { code: "ETIMEDOUT" }),
      Object.assign(new Error("Mailbox busy"), { responseCode: 450, rejected: ["a@example.com"] }),
      Object.assign(new Error("Invalid login"), { responseCode: 535, response: "535 5.7.8 Authentication failed" }),
    ]) {
      sendMail.mockRejectedValueOnce(failure);
      const error = await provider.send({ to: "a@example.com", subject: "S", text: "T" }).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(PermanentEmailError);
    }
  });

  it("never lets the connection string into an error message", async () => {
    sendMail.mockRejectedValue(new Error("connect ECONNREFUSED while using smtp://user:secret@mail.example.com:587"));
    const provider = new SmtpEmailProvider("smtp://user:secret@mail.example.com:587", "from@example.com");

    const error = (await provider.send({ to: "a@example.com", subject: "S", text: "T" }).catch((err: unknown) => err)) as Error;

    expect(error.message).not.toContain("secret");
    expect(error.message).toContain("[url]");
  });
});

describe("error classification", () => {
  it("describeSendError prefers the server reply and caps its length", () => {
    expect(describeSendError({ response: "550 No such user" })).toBe("550 No such user");
    expect(describeSendError(new Error("x".repeat(1000)))).toHaveLength(300);
    expect(describeSendError("plain text")).toBe("plain text");
  });

  it("only a 5xx with a rejected recipient is permanent", () => {
    expect(isPermanentSmtpFailure({ responseCode: 550, rejected: ["a@example.com"] })).toBe(true);
    expect(isPermanentSmtpFailure({ responseCode: 550, rejected: [] })).toBe(false);
    expect(isPermanentSmtpFailure({ responseCode: 450, rejected: ["a@example.com"] })).toBe(false);
    expect(isPermanentSmtpFailure(new Error("boom"))).toBe(false);
  });
});

describe("the configured provider", () => {
  it("is the log provider in tests, can be replaced, and goes back to the configured one", () => {
    setEmailProvider(null);
    expect(getEmailProvider().name).toBe("log");

    const fake = { name: "fake", send: vi.fn() };
    setEmailProvider(fake);
    expect(getEmailProvider()).toBe(fake);

    setEmailProvider(null);
    expect(getEmailProvider().name).toBe("log");
  });

  it("the portal origin is the first allowed web origin", () => {
    expect(portalOrigin()).toBe("http://localhost:3000");
  });
});
