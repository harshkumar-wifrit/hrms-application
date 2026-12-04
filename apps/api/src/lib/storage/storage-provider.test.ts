// Spec 36: the local provider's signed links and write-once storage, and the parts the S3 provider shares.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import {
  attachmentDisposition,
  documentStorageKey,
  LocalDiskStorageProvider,
  StorageObjectTooLargeError,
  STORAGE_KEY_PATTERN,
} from "./storage-provider.js";

const KEY = documentStorageKey("tenantA", "employee1", "0f8fad5b-d9cb-469f-a165-70867728950e");
let root: string;
let provider: LocalDiskStorageProvider;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "hrms-storage-"));
  provider = new LocalDiskStorageProvider(root, "s".repeat(32), "http://api.test");
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const tokenOf = (url: string): string => url.split("/storage/local/")[1]!;

describe("storage keys", () => {
  it("are tenants/{tenantId}/employees/{employeeId}/{uuid}, and nothing else is accepted", () => {
    expect(KEY).toBe("tenants/tenantA/employees/employee1/0f8fad5b-d9cb-469f-a165-70867728950e");
    expect(STORAGE_KEY_PATTERN.test(KEY)).toBe(true);
    expect(STORAGE_KEY_PATTERN.test("tenants/a/employees/../../etc/passwd")).toBe(false);
    expect(() => provider.filePath("../outside")).toThrow(/storage key/);
  });
});

describe("LocalDiskStorageProvider links", () => {
  it("an upload link is for one key, one type and one size, and expires", async () => {
    const link = await provider.presignUpload({ key: KEY, contentType: "application/pdf", sizeBytes: 5, expiresInSeconds: 120 });
    expect(link.method).toBe("PUT");
    expect(link.headers).toEqual({ "Content-Type": "application/pdf" });
    const claims = provider.verifyToken(tokenOf(link.url), "put");
    expect(claims).toMatchObject({ op: "put", key: KEY, contentType: "application/pdf", sizeBytes: 5 });
    // Not a download link, and dead once its time is up.
    expect(provider.verifyToken(tokenOf(link.url), "get")).toBeNull();
    expect(provider.verifyToken(tokenOf(link.url), "put", Date.now() + 121_000)).toBeNull();
  });

  it("a download link is valid for its 60 seconds only", async () => {
    const link = await provider.presignDownload({ key: KEY, filename: "a.pdf", contentType: "application/pdf", expiresInSeconds: 60 });
    expect(new Date(link.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(60_000);
    expect(provider.verifyToken(tokenOf(link.url), "get", Date.now() + 59_000)).not.toBeNull();
    expect(provider.verifyToken(tokenOf(link.url), "get", Date.now() + 61_000)).toBeNull();
  });

  it("a tampered or foreign-signed token is refused", async () => {
    const link = await provider.presignDownload({ key: KEY, filename: "a.pdf", contentType: "application/pdf", expiresInSeconds: 60 });
    const [payload, signature] = tokenOf(link.url).split(".");
    const otherClaims = { op: "get", key: KEY.replace("tenantA", "tenantB"), exp: Date.now() + 60_000, contentType: "application/pdf", filename: "a.pdf" };
    const forged = Buffer.from(JSON.stringify(otherClaims)).toString("base64url");
    expect(provider.verifyToken(`${forged}.${signature}`, "get")).toBeNull();
    const other = new LocalDiskStorageProvider(root, "x".repeat(32), "http://api.test");
    expect(other.verifyToken(`${payload}.${signature}`, "get")).toBeNull();
    expect(provider.verifyToken("garbage", "get")).toBeNull();
  });
});

describe("LocalDiskStorageProvider files", () => {
  it("writes a key once, never over an existing file", async () => {
    expect(await provider.writeOnce(KEY, Buffer.from("first"))).toBe(true);
    expect(await provider.writeOnce(KEY, Buffer.from("second"))).toBe(false);
    expect(await readFile(provider.filePath(KEY), "utf8")).toBe("first");
    expect(await provider.head(KEY)).toEqual({ sizeBytes: 5, contentType: null });
  });

  it("reads within the limit and refuses a larger object", async () => {
    expect((await provider.read(KEY, 10)).toString()).toBe("first");
    await expect(provider.read(KEY, 4)).rejects.toBeInstanceOf(StorageObjectTooLargeError);
  });

  it("head is null for a key with nothing stored", async () => {
    expect(await provider.head(documentStorageKey("tenantA", "employee1", "1f8fad5b-d9cb-469f-a165-70867728950e"))).toBeNull();
  });
});

describe("attachmentDisposition", () => {
  it("keeps an ASCII fallback with no quotes, and the real name encoded", () => {
    expect(attachmentDisposition('report "final".pdf')).toBe(`attachment; filename="report _final_.pdf"; filename*=UTF-8''report%20%22final%22.pdf`);
    expect(attachmentDisposition("पासपोर्ट.pdf")).toMatch(/^attachment; filename="_+\.pdf"; filename\*=UTF-8''%E0/);
  });
});
