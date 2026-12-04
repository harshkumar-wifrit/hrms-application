// Where document bytes live (spec 36, PRD §12 "Object storage": encrypted files, short-lived signed links). One small
// interface, like the email provider's: a private S3-compatible bucket in production (AWS, or MinIO in development
// through S3_ENDPOINT), and the local disk behind the API's own signed links for development and tests.
//
// The browser never sends a file through a product route. It asks for an upload link, PUTs the bytes straight to the
// store, and later opens a download link valid for 60 seconds. Both links are for one key only, and an upload link
// can write a key once: a second PUT is refused, so nothing can replace a file after it has been scanned.
import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, HeadObjectCommand, NotFound, PutObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { DocumentUploadTarget } from "@hrms/shared";
import { env } from "../env.js";
import { AppError } from "../errors.js";

export type UploadLinkParams = { key: string; contentType: string; sizeBytes: number; expiresInSeconds: number };
export type DownloadLinkParams = { key: string; filename: string; contentType: string; expiresInSeconds: number };
export type StoredObject = { sizeBytes: number; contentType: string | null };

export interface StorageProvider {
  readonly name: string;
  /** A PUT link that writes `key` once, for exactly this content type and size. */
  presignUpload(params: UploadLinkParams): Promise<DocumentUploadTarget>;
  /** A GET link that downloads `key` as an attachment named `filename`. */
  presignDownload(params: DownloadLinkParams): Promise<{ url: string; expiresAt: string }>;
  /** What is stored under `key`, or null when nothing is. */
  head(key: string): Promise<StoredObject | null>;
  /** The stored bytes. Refuses an object larger than `maxBytes` without reading it. */
  read(key: string, maxBytes: number): Promise<Buffer>;
}

/** `tenants/{tenantId}/employees/{employeeId}/{uuid}` — the only shape of key this app writes (spec 36). */
export const STORAGE_KEY_PATTERN = /^tenants\/[A-Za-z0-9_-]+\/employees\/[A-Za-z0-9_-]+\/[0-9a-f-]{36}$/;

export const documentStorageKey = (tenantId: string, employeeId: string, uuid: string): string =>
  `tenants/${tenantId}/employees/${employeeId}/${uuid}`;

const assertKey = (key: string): void => {
  if (!STORAGE_KEY_PATTERN.test(key)) throw new Error("Refusing a storage key this app does not write");
};

const expiresAtIso = (seconds: number): string => new Date(Date.now() + seconds * 1000).toISOString();

/** `attachment; filename="…"; filename*=UTF-8''…` — the ASCII fallback has no quote or backslash to escape. */
export const attachmentDisposition = (filename: string): string => {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
};

export class StorageObjectTooLargeError extends Error {
  constructor() {
    super("The stored object is larger than allowed");
    this.name = "StorageObjectTooLargeError";
  }
}

// ─── Local disk (development and tests) ─────────────────────────────────────────────────────────

type LocalTokenClaims =
  | { op: "put"; key: string; exp: number; contentType: string; sizeBytes: number }
  | { op: "get"; key: string; exp: number; contentType: string; filename: string };

const base64url = (value: Buffer | string): string => Buffer.from(value).toString("base64url");

/**
 * Files under a directory on this machine, behind links the API serves itself (`/storage/local/:token`, mounted only
 * when this provider is in use). A link is a signed, expiring claim for one key and one operation; the secret never
 * leaves the server. Refused in production by env.ts.
 */
export class LocalDiskStorageProvider implements StorageProvider {
  readonly name = "local";

  constructor(
    private readonly root: string,
    private readonly secret: string,
    private readonly publicUrl: string,
  ) {}

  private sign(payload: string): string {
    return createHmac("sha256", this.secret).update(`storage-link:v1:${payload}`).digest("base64url");
  }

  issueToken(claims: LocalTokenClaims): string {
    const payload = base64url(JSON.stringify(claims));
    return `${payload}.${this.sign(payload)}`;
  }

  /** The claims of a valid, unexpired token for `op`, or null. */
  verifyToken(token: string, op: LocalTokenClaims["op"], now: number = Date.now()): LocalTokenClaims | null {
    const [payload, signature, extra] = token.split(".");
    if (!payload || !signature || extra !== undefined) return null;
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as LocalTokenClaims;
      if (claims.op !== op || typeof claims.exp !== "number" || claims.exp < now) return null;
      if (!STORAGE_KEY_PATTERN.test(claims.key)) return null;
      return claims;
    } catch {
      return null;
    }
  }

  filePath(key: string): string {
    assertKey(key);
    return path.join(this.root, ...key.split("/"));
  }

  async presignUpload({ key, contentType, sizeBytes, expiresInSeconds }: UploadLinkParams): Promise<DocumentUploadTarget> {
    assertKey(key);
    const token = this.issueToken({ op: "put", key, exp: Date.now() + expiresInSeconds * 1000, contentType, sizeBytes });
    return { method: "PUT", url: `${this.publicUrl}/storage/local/${token}`, headers: { "Content-Type": contentType }, expiresAt: expiresAtIso(expiresInSeconds) };
  }

  async presignDownload({ key, filename, contentType, expiresInSeconds }: DownloadLinkParams): Promise<{ url: string; expiresAt: string }> {
    assertKey(key);
    const token = this.issueToken({ op: "get", key, exp: Date.now() + expiresInSeconds * 1000, contentType, filename });
    return { url: `${this.publicUrl}/storage/local/${token}`, expiresAt: expiresAtIso(expiresInSeconds) };
  }

  /** Writes the bytes once: a key that already holds a file is refused (returns false), never overwritten. */
  async writeOnce(key: string, bytes: Buffer): Promise<boolean> {
    const target = this.filePath(key);
    await mkdir(path.dirname(target), { recursive: true });
    try {
      const handle = await open(target, "wx");
      try {
        await handle.writeFile(bytes);
      } finally {
        await handle.close();
      }
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const info = await stat(this.filePath(key));
      // The disk keeps no content type; the upload route only accepted the one the link was issued for.
      return { sizeBytes: info.size, contentType: null };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async read(key: string, maxBytes: number): Promise<Buffer> {
    const target = this.filePath(key);
    const info = await stat(target);
    if (info.size > maxBytes) throw new StorageObjectTooLargeError();
    return readFile(target);
  }
}

// ─── S3-compatible bucket ───────────────────────────────────────────────────────────────────────

export type S3StorageConfig = { bucket: string; region: string; endpoint?: string; forcePathStyle?: boolean };

/**
 * A private bucket. Every object is written with server-side encryption and `If-None-Match: *` (a key is written
 * once); the upload link signs the content type, the length and both of those headers, so a PUT that differs in any
 * of them is refused by the bucket itself. The bucket's own settings — default encryption, public access blocked, the
 * CORS rule for the web origin, no lifecycle deletion — are a deployment task (coding-standards.md).
 */
export class S3StorageProvider implements StorageProvider {
  readonly name = "s3";
  private readonly client: S3Client;

  constructor(private readonly config: S3StorageConfig) {
    this.client = new S3Client({ region: config.region, endpoint: config.endpoint, forcePathStyle: config.forcePathStyle ?? false });
  }

  async presignUpload({ key, contentType, sizeBytes, expiresInSeconds }: UploadLinkParams): Promise<DocumentUploadTarget> {
    assertKey(key);
    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: sizeBytes,
      ServerSideEncryption: "AES256",
      IfNoneMatch: "*",
    });
    const url = await getSignedUrl(this.client, command, {
      expiresIn: expiresInSeconds,
      signableHeaders: new Set(["content-type", "content-length", "if-none-match"]),
      unhoistableHeaders: new Set(["x-amz-server-side-encryption"]),
    });
    // The browser sets Content-Length itself (it may not be set by a script); the rest it must send as given.
    return {
      method: "PUT",
      url,
      headers: { "Content-Type": contentType, "If-None-Match": "*", "x-amz-server-side-encryption": "AES256" },
      expiresAt: expiresAtIso(expiresInSeconds),
    };
  }

  async presignDownload({ key, filename, contentType, expiresInSeconds }: DownloadLinkParams): Promise<{ url: string; expiresAt: string }> {
    assertKey(key);
    const command = new GetObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      ResponseContentDisposition: attachmentDisposition(filename),
      ResponseContentType: contentType,
      ResponseCacheControl: "no-store",
    });
    return { url: await getSignedUrl(this.client, command, { expiresIn: expiresInSeconds }), expiresAt: expiresAtIso(expiresInSeconds) };
  }

  async head(key: string): Promise<StoredObject | null> {
    assertKey(key);
    try {
      const result = await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }));
      return { sizeBytes: Number(result.ContentLength ?? 0), contentType: result.ContentType ?? null };
    } catch (err) {
      if (err instanceof NotFound || (err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404)) return null;
      throw err;
    }
  }

  async read(key: string, maxBytes: number): Promise<Buffer> {
    assertKey(key);
    const result = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
    if (Number(result.ContentLength ?? 0) > maxBytes) {
      await result.Body?.transformToByteArray().catch(() => undefined);
      throw new StorageObjectTooLargeError();
    }
    if (!result.Body) return Buffer.alloc(0);
    return Buffer.from(await result.Body.transformToByteArray());
  }
}

// ─── The configured provider ────────────────────────────────────────────────────────────────────

/** The local provider's link secret: its own variable, else derived from the access-token secret (like spec 32's). */
export const localSigningSecret = (): string =>
  env.STORAGE_SIGNING_SECRET ?? createHmac("sha256", env.JWT_ACCESS_SECRET).update("storage-link:v1").digest("hex");

export const createStorageProvider = (): StorageProvider => {
  if (env.STORAGE_PROVIDER === "local") {
    return new LocalDiskStorageProvider(path.resolve(env.STORAGE_LOCAL_DIR), localSigningSecret(), env.API_PUBLIC_URL);
  }
  if (!env.S3_BUCKET || !env.S3_REGION) {
    // A clear answer on the documents routes, not a crash at start: the bucket is created at deployment (region: PRD Q-8).
    throw new AppError(503, "SERVICE_UNAVAILABLE", "Document storage is not set up yet. Ask your administrator.");
  }
  return new S3StorageProvider({ bucket: env.S3_BUCKET, region: env.S3_REGION, endpoint: env.S3_ENDPOINT, forcePathStyle: env.S3_FORCE_PATH_STYLE });
};

let current: StorageProvider | null = null;

export const getStorageProvider = (): StorageProvider => {
  current ??= createStorageProvider();
  return current;
};

/** For tests: a provider of their own, or `null` to go back to the configured one. */
export const setStorageProvider = (provider: StorageProvider | null): void => {
  current = provider;
};
