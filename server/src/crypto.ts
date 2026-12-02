import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";

/** Tollgate keys are stored as hashes only; the plaintext is shown once, at creation. */
export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function newVirtualKey(): string {
  return `tg_${randomBytes(24).toString("base64url")}`;
}

/** Stable hash of anything JSON-able, for cache keys. */
export function digest(...parts: string[]): string {
  const h = createHash("sha256");
  for (const p of parts) h.update(p).update("\0");
  return h.digest("hex");
}

/**
 * Encrypts provider API keys at rest with AES-256-GCM. The key is derived
 * from TOLLGATE_SECRET, so a copied database alone doesn't leak them.
 */
export class Vault {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (secret.length < 16) throw new Error("TOLLGATE_SECRET must be at least 16 characters");
    this.key = scryptSync(secret, "tollgate-vault-v1", 32);
  }

  seal(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
  }

  open(sealed: string): string {
    const [version, iv, tag, data] = sealed.split(".");
    if (version !== "v1" || !iv || !tag || !data) throw new Error("not a sealed value");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  }
}
