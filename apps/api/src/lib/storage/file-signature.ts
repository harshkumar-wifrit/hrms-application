// Does a stored file start the way its declared type says it must (spec 36: "content type re-checked server-side after
// upload")? The browser's content type and the file name are both the uploader's word; the first bytes are not.
import type { DocumentContentType } from "@hrms/shared";

const startsWith = (bytes: Buffer, signature: readonly number[]): boolean =>
  bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value);

const SIGNATURES: Record<DocumentContentType, (bytes: Buffer) => boolean> = {
  // "%PDF-"
  "application/pdf": (bytes) => startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]),
  "image/png": (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/jpeg": (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]),
  // A .docx is a ZIP package ("PK\x03\x04") holding word/document.xml; the part name sits in the clear in the archive.
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": (bytes) =>
    startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) && bytes.includes("word/", 0, "latin1"),
};

export const matchesDeclaredType = (bytes: Buffer, contentType: DocumentContentType): boolean => SIGNATURES[contentType](bytes);
