// How an email leaves the system (spec 30, PRD §12 "Failure handling"). One small interface so the transport is a
// one-file decision: today vendor-neutral SMTP (nodemailer) and a log provider for development and tests; a
// transactional API (Resend, SES) would be a third class here and a branch in `createEmailProvider`.
//
// Credentials come from the environment (`SMTP_URL`) and never reach the UI, a log line or an error message
// the UI shows — `describeSendError` keeps only the SMTP reply text, never the connection string.
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env.js";

export type EmailMessage = { to: string; subject: string; text: string };
export type EmailSendResult = { providerMessageId: string };

export interface EmailProvider {
  readonly name: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

/** The provider refused this message for a reason a retry cannot fix (the address does not exist). */
export class PermanentEmailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentEmailError";
  }
}

/** `a***@example.com` — enough to recognise an address in a log, not enough to harvest one. */
export const maskEmail = (address: string): string => {
  const at = address.lastIndexOf("@");
  if (at < 1) return "***";
  return `${address.slice(0, 1)}***${address.slice(at)}`;
};

type LogLine = (line: string) => void;

/**
 * Development and test: writes one redacted line per message (masked recipient, subject, size — never the body,
 * which may hold a person's name or a link) and "sends" it. Silent under test unless given a sink.
 */
export class LogEmailProvider implements EmailProvider {
  readonly name = "log";
  private counter = 0;

  constructor(private readonly sink: LogLine = defaultSink) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    this.counter += 1;
    this.sink(`[email] to=${maskEmail(message.to)} subject=${JSON.stringify(message.subject)} bytes=${Buffer.byteLength(message.text)}`);
    return { providerMessageId: `log-${Date.now()}-${this.counter}` };
  }
}

const defaultSink: LogLine = (line) => {
  if (env.NODE_ENV !== "test") console.info(line);
};

type SmtpSendError = Error & { responseCode?: number; rejected?: string[]; response?: string };

/** Only the server's own reply text — the error's other fields can carry the connection details. */
export const describeSendError = (err: unknown): string => {
  const error = err as SmtpSendError;
  const text = typeof error?.response === "string" && error.response.trim() !== "" ? error.response : error instanceof Error ? error.message : String(err);
  return text.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s]+/gi, "[url]").slice(0, 300);
};

/**
 * A 5xx reply that names the recipient as rejected is permanent (the mailbox does not exist); anything else —
 * a timeout, a 4xx, a refused connection, a rejected login — is transient or an operator problem, so it retries.
 */
export const isPermanentSmtpFailure = (err: unknown): boolean => {
  const error = err as SmtpSendError;
  const code = error?.responseCode;
  return typeof code === "number" && code >= 500 && code < 600 && Array.isArray(error.rejected) && error.rejected.length > 0;
};

export class SmtpEmailProvider implements EmailProvider {
  readonly name = "smtp";
  private transporter: Transporter | null = null;

  constructor(
    private readonly smtpUrl: string,
    private readonly from: string,
  ) {}

  private transport(): Transporter {
    this.transporter ??= nodemailer.createTransport(this.smtpUrl);
    return this.transporter;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    try {
      const info = await this.transport().sendMail({ from: this.from, to: message.to, subject: message.subject, text: message.text });
      return { providerMessageId: String(info.messageId) };
    } catch (err) {
      const summary = describeSendError(err);
      throw isPermanentSmtpFailure(err) ? new PermanentEmailError(summary) : new Error(summary);
    }
  }
}

export const createEmailProvider = (): EmailProvider =>
  env.EMAIL_PROVIDER === "smtp" ? new SmtpEmailProvider(env.SMTP_URL!, env.EMAIL_FROM) : new LogEmailProvider();

let current: EmailProvider | null = null;

export const getEmailProvider = (): EmailProvider => {
  current ??= createEmailProvider();
  return current;
};

/** For tests: a provider of their own, or `null` to go back to the configured one. */
export const setEmailProvider = (provider: EmailProvider | null): void => {
  current = provider;
};

/** The address people open from an email: the web app's first allowed origin. */
export const portalOrigin = (): string => (env.WEB_ORIGIN.split(",").filter(Boolean)[0] ?? "").replace(/\/+$/, "");
