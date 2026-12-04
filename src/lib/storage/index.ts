import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { env } from "@/lib/env";
import { connectDb } from "@/lib/db/connect";
import { hmacHex, safeEqualHex } from "@/lib/crypto/keys";

/**
 * Private document storage. Files are encrypted at rest (AES-256-GCM, per-file derived key) and never served from a
 * public path. Downloads go through a permission-checked route using a short-lived signed token (long spec §11, §14).
 * The adapter interface lets production swap in S3/Azure Blob (with SSE-KMS) without touching callers.
 */
export interface StorageAdapter {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Permanently remove the stored object (retention disposition only). Missing objects are not an error. */
  delete(key: string): Promise<void>;
}

const MAGIC = Buffer.from("CRM1");
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9/_\-.]{0,200}$/;

function safePath(key: string): string {
  if (!KEY_RE.test(key) || key.includes("..") || key.includes("//")) throw new Error("Invalid storage key");
  const root = resolve(env().DOCS_DIR);
  const full = resolve(root, key);
  if (!full.startsWith(root + sep)) throw new Error("Invalid storage key");
  return full;
}

function fileKey(salt: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", env().APP_SECRET, salt, "document-file-key", 32));
}

/** AES-256-GCM with a per-file derived key. Shared by every driver, so files are encrypted before they leave the app. */
function encryptFile(data: Buffer): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", fileKey(salt), iv);
  const enc = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), enc]);
}

function decryptFile(buf: Buffer): Buffer {
  if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error("Corrupt or unsupported stored file");
  const salt = buf.subarray(4, 20);
  const iv = buf.subarray(20, 32);
  const tag = buf.subarray(32, 48);
  const decipher = createDecipheriv("aes-256-gcm", fileKey(salt), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(48)), decipher.final()]);
}

export class LocalEncryptedStorage implements StorageAdapter {
  async put(key: string, data: Buffer) {
    const path = safePath(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, encryptFile(data), { flag: "wx" }); // never overwrite
  }
  async get(key: string) {
    return decryptFile(await readFile(safePath(key)));
  }
  async delete(key: string) {
    try {
      await unlink(safePath(key));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
}

/**
 * Encrypted files stored in MongoDB GridFS (the same Atlas cluster). Needed on serverless hosts such as Vercel, where the
 * local disk is read-only/ephemeral. The bytes are already AES-256-GCM encrypted by the app, so the database only ever
 * holds ciphertext. Swap for S3/Blob + SSE-KMS later by implementing StorageAdapter; callers do not change.
 */
export class MongoGridFsStorage implements StorageAdapter {
  private async bucket() {
    const m = await connectDb();
    return new m.mongo.GridFSBucket(m.connection.db!, { bucketName: "document_files" });
  }
  async put(key: string, data: Buffer) {
    if (!KEY_RE.test(key) || key.includes("..") || key.includes("//")) throw new Error("Invalid storage key");
    const bucket = await this.bucket();
    if ((await bucket.find({ filename: key }).limit(1).toArray()).length) throw new Error("Storage key already exists"); // never overwrite
    await new Promise<void>((resolveWrite, reject) => {
      const up = bucket.openUploadStream(key);
      up.once("error", reject);
      up.once("finish", () => resolveWrite());
      up.end(encryptFile(data));
    });
  }
  async get(key: string) {
    const bucket = await this.bucket();
    const chunks: Buffer[] = [];
    try {
      for await (const c of bucket.openDownloadStreamByName(key)) chunks.push(c as Buffer);
    } catch (e) {
      throw new Error(`Stored file not found (${(e as Error).message})`);
    }
    return decryptFile(Buffer.concat(chunks));
  }
  async delete(key: string) {
    const bucket = await this.bucket();
    for (const f of await bucket.find({ filename: key }).toArray()) await bucket.delete(f._id);
  }
}

/** STORAGE_DRIVER=local|mongo. Default: mongo on Vercel (no persistent disk), local everywhere else. */
export function storageDriver(): "local" | "mongo" {
  const d = env().STORAGE_DRIVER;
  if (d) return d;
  return process.env.VERCEL ? "mongo" : "local";
}

let adapter: StorageAdapter | null = null;
export function storage(): StorageAdapter {
  return (adapter ??= storageDriver() === "mongo" ? new MongoGridFsStorage() : new LocalEncryptedStorage());
}
/** Test/production override (e.g. S3 adapter). */
export function setStorage(a: StorageAdapter | null) {
  adapter = a;
}

/** Object keys are server-generated: <scope>/<uuid> — never derived from user-supplied file names. */
export function newObjectKey(scope: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(scope)) throw new Error("Invalid scope");
  return `${scope}/${randomUUID()}`;
}

export const sha256Hex = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/* --------------------------- signed download tokens --------------------------- */

export interface DownloadClaims {
  /** document/receipt id in the DB */
  id: string;
  /** user the token was minted for — the route re-checks it matches the session user */
  uid: string;
  exp: number; // unix seconds
}

const b64 = (s: string) => Buffer.from(s).toString("base64url");

export function signDownloadToken(id: string, uid: string, ttlSec = 60): string {
  const claims: DownloadClaims = { id, uid, exp: Math.floor(Date.now() / 1000) + ttlSec };
  const body = b64(JSON.stringify(claims));
  return `${body}.${hmacHex("download-token", body)}`;
}

export function verifyDownloadToken(token: string): DownloadClaims | null {
  const [body, sig] = token.split(".");
  if (!body || !sig || !/^[0-9a-f]+$/.test(sig) || !safeEqualHex(hmacHex("download-token", body), sig)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as DownloadClaims;
    return claims.exp > Math.floor(Date.now() / 1000) ? claims : null;
  } catch {
    return null;
  }
}

/* ------------------------------ upload checks ------------------------------ */

/**
 * Vercel serverless functions reject request bodies over ~4.5 MB, so uploads are capped just under that there.
 * Elsewhere the limit is 15 MB. (Larger files on Vercel need direct-to-storage uploads — see the hosting checklist.)
 */
export const MAX_UPLOAD_BYTES = process.env.VERCEL ? 4 * 1024 * 1024 : 15 * 1024 * 1024;
export const MAX_UPLOAD_LABEL = `${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`;

const SIGNATURES: { ext: string[]; mime: string; test: (b: Buffer) => boolean }[] = [
  { ext: ["pdf"], mime: "application/pdf", test: (b) => b.subarray(0, 5).toString() === "%PDF-" },
  { ext: ["png"], mime: "image/png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: ["jpg", "jpeg"], mime: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: ["docx", "xlsx"], mime: "application/vnd.openxmlformats-officedocument", test: (b) => b[0] === 0x50 && b[1] === 0x4b },
  { ext: ["doc"], mime: "application/msword", test: (b) => b.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])) },
];

export interface ScanResult {
  ok: boolean;
  reason?: string;
  engine: string;
  contentType?: string;
}

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

/**
 * Upload validation + malware-scan hook. Default engine: size, extension↔magic-byte match, EICAR signature.
 * Production: replace via `setScanner()` with ClamAV/commercial scanning (spec §11 "malware scanning").
 */
export type Scanner = (data: Buffer, fileName: string) => Promise<ScanResult>;

export const defaultScanner: Scanner = async (data, fileName) => {
  const engine = "builtin-signature-check";
  if (data.length === 0) return { ok: false, reason: "File is empty.", engine };
  if (data.length > MAX_UPLOAD_BYTES) return { ok: false, reason: `File exceeds the ${MAX_UPLOAD_LABEL} limit.`, engine };
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  const sig = SIGNATURES.find((s) => s.ext.includes(ext));
  if (!sig) return { ok: false, reason: "Unsupported file type (allowed: PDF, PNG, JPG, DOC, DOCX, XLSX).", engine };
  if (!sig.test(data)) return { ok: false, reason: "File contents do not match its extension.", engine };
  if (data.includes(Buffer.from(EICAR))) return { ok: false, reason: "Malware signature detected.", engine };
  return { ok: true, engine, contentType: sig.mime };
};

let scanner: Scanner = defaultScanner;
export const setScanner = (s: Scanner) => {
  scanner = s;
};
export const scanUpload: Scanner = (d, n) => scanner(d, n);

/** Strip path separators / control chars from a user-supplied file name (display only; never used as a path). */
export function cleanFileName(name: string): string {
  return name.replace(/[\\/\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 150) || "file";
}
