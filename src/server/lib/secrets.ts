import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "../env";
import { AppError } from "./errors";

/**
 * Envelope-free symmetric encryption for integration credentials stored in
 * the database (Meta tokens, ZR Express API key). AES-256-GCM, 96-bit random
 * IV, 128-bit tag. The key lives outside the database (SECRETS_ENC_KEY); each
 * ciphertext records the id of the key that produced it so the key can be
 * rotated (SECRETS_ENC_KEY_PREVIOUS stays decrypt-only).
 */
export interface Sealed {
  ciphertext: string;
  iv: string;
  tag: string;
  keyId: string;
}

const DEV_KEY = createHash("sha256").update("hanutek-dev-only-secrets-key").digest();

function parseKey(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new Error("SECRETS_ENC_KEY must be 32 bytes, base64-encoded");
  return buf;
}

export const keyIdOf = (key: Buffer) => createHash("sha256").update(key).digest("hex").slice(0, 12);

function keys(): { current: Buffer; previous: Buffer | null } {
  const e = env();
  const current = parseKey(e.SECRETS_ENC_KEY);
  if (!current) {
    if (e.NODE_ENV === "production" && process.env.LOCAL_PREVIEW !== "1") {
      throw new AppError("NOT_CONFIGURED", "SECRETS_ENC_KEY is not configured");
    }
    return { current: DEV_KEY, previous: parseKey(e.SECRETS_ENC_KEY_PREVIOUS) };
  }
  return { current, previous: parseKey(e.SECRETS_ENC_KEY_PREVIOUS) };
}

export function seal(plaintext: string): Sealed {
  const { current } = keys();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", current, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { ciphertext: ciphertext.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), keyId: keyIdOf(current) };
}

export function open(sealed: Sealed): string {
  const { current, previous } = keys();
  const key = sealed.keyId === keyIdOf(current) ? current : previous && sealed.keyId === keyIdOf(previous) ? previous : null;
  if (!key) throw new AppError("NOT_CONFIGURED", "The key that encrypted this secret is not available");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]).toString("utf8");
}

/** Last 4 characters, for display ("…a1b2"); never more. */
export const last4 = (secret: string) => (secret.length >= 8 ? secret.slice(-4) : "");
