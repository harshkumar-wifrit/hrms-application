// The local provider's links (spec 36): what an S3 presigned URL does, served by the API for development and tests.
// Mounted only when STORAGE_PROVIDER=local (never in production — env.ts refuses it), outside API_MOUNTS like the API
// docs: these are not product routes, they hold no session and read no tenant. The signed token is the whole
// authority, exactly as a presigned URL's signature is, and it names one key and one operation until it expires.
import express, { Router } from "express";
import { DOCUMENT_MAX_BYTES } from "@hrms/shared";
import { attachmentDisposition, type LocalDiskStorageProvider } from "./storage-provider.js";

export const LOCAL_STORAGE_MOUNT = "/storage/local";

const refuse = (res: express.Response, status: number, message: string): void => {
  res.status(status).type("text/plain").send(message);
};

export const createLocalStorageRouter = (provider: LocalDiskStorageProvider): Router => {
  const router = Router();

  router.put(
    "/:token",
    // Any content type: the bytes are checked against the link, not parsed. One byte over the limit is enough to refuse.
    express.raw({ type: () => true, limit: DOCUMENT_MAX_BYTES + 1 }),
    async (req, res, next) => {
      try {
        const claims = provider.verifyToken(String(req.params.token), "put");
        if (!claims || claims.op !== "put") return refuse(res, 403, "This upload link is not valid or has expired.");
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (req.get("content-type") !== claims.contentType) return refuse(res, 403, "The file's type does not match the upload link.");
        if (body.length !== claims.sizeBytes) return refuse(res, 403, "The file's size does not match the upload link.");
        if (!(await provider.writeOnce(claims.key, body))) return refuse(res, 412, "This upload link has already been used.");
        res.status(200).end();
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/:token", async (req, res, next) => {
    try {
      const claims = provider.verifyToken(String(req.params.token), "get");
      if (!claims || claims.op !== "get") return refuse(res, 403, "This download link is not valid or has expired.");
      const stored = await provider.head(claims.key);
      if (!stored) return refuse(res, 404, "Not found.");
      res.set({
        "Content-Type": claims.contentType,
        "Content-Disposition": attachmentDisposition(claims.filename),
        "Cache-Control": "no-store",
      });
      res.sendFile(provider.filePath(claims.key), { dotfiles: "allow" });
    } catch (err) {
      next(err);
    }
  });

  return router;
};
