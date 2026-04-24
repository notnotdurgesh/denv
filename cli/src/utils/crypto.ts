import crypto from "crypto";

// ─── AES-256-GCM ─────────────────────────────────────────────────────────────
//
// The primary ciphertext format used by both the server and web client is:
//   { iv: hex, content: hex, tag: hex }
//
// Key encoding: all AES-256 keys in this system are 64-char hex strings (32 bytes).
// A previous implementation incorrectly used base64 for the key encoding
// and different field names (.authTag, .encrypted) — that is fixed here.
//

function hexKeyToBuffer(keyHex: string): Buffer {
  const key = Buffer.from(keyHex, "hex");
  if (key.length !== 32) {
    throw new Error(
      `Invalid AES-256 key: expected 32 bytes from 64-char hex string, ` +
      `got ${key.length} bytes from '${keyHex.length}'-char input. ` +
      `Ensure the key is the output of crypto.randomBytes(32).toString("hex").`
    );
  }
  return key;
}

export type EncryptedPayload = {
  iv: string;
  content: string;
  tag: string;
};

/**
 * Encrypt plaintext using AES-256-GCM.
 * @param plaintext - UTF-8 string to encrypt
 * @param keyHex - 64-character hex string (32 bytes)
 * @returns { iv, content, tag } all hex-encoded — matches server/web format exactly
 */
export function encryptSymmetric(plaintext: string, keyHex: string): EncryptedPayload {
  const key = hexKeyToBuffer(keyHex);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("hex"),
    content: encrypted.toString("hex"),
    tag: tag.toString("hex"),
  };
}

/**
 * Decrypt AES-256-GCM ciphertext.
 * Accepts the canonical object format { iv, content, tag } (all hex).
 * Also accepts the legacy colon-separated base64 string format for backward compat.
 * @param ciphertext - EncryptedPayload object or legacy string
 * @param keyHex - 64-character hex string (32 bytes)
 * @returns Decrypted UTF-8 string
 */
export function decryptSymmetric(
  ciphertext: EncryptedPayload | string | any,
  keyHex: string
): string {
  const key = hexKeyToBuffer(keyHex);

  let iv: Buffer;
  let content: Buffer;
  let tag: Buffer;

  if (typeof ciphertext === "string") {
    // Legacy colon-separated base64 format: "ivBase64:tagBase64:contentBase64"
    // This format was used by an earlier CLI version; not produced by server/web.
    const parts = ciphertext.split(":");
    if (parts.length !== 3) {
      throw new Error(
        `Invalid ciphertext string format. Expected "ivB64:tagB64:contentB64", got ${parts.length} parts.`
      );
    }
    iv = Buffer.from(parts[0]!, "base64");
    tag = Buffer.from(parts[1]!, "base64");
    content = Buffer.from(parts[2]!, "base64");
  } else if (ciphertext && typeof ciphertext === "object") {
    // Primary format: { iv: hex, content: hex, tag: hex }
    // This is what the server and web client produce.
    const ivHex: string | undefined = ciphertext.iv;
    const contentHex: string | undefined = ciphertext.content;
    // Accept both .tag (server/web) and .authTag (legacy CLI format)
    const tagHex: string | undefined = ciphertext.tag ?? ciphertext.authTag;

    if (!ivHex || !contentHex || !tagHex) {
      throw new Error(
        `Invalid ciphertext object. Expected { iv, content, tag } (all hex). ` +
        `Got: ${JSON.stringify(Object.keys(ciphertext))}`
      );
    }
    iv = Buffer.from(ivHex, "hex");
    content = Buffer.from(contentHex, "hex");
    tag = Buffer.from(tagHex, "hex");
  } else {
    throw new Error(`Unsupported ciphertext type: ${typeof ciphertext}`);
  }

  // Validate IV length (AES-GCM standard: 12 bytes)
  if (iv.length !== 12) {
    throw new Error(`Invalid IV length: expected 12 bytes, got ${iv.length}`);
  }
  // Validate auth tag length (AES-GCM: 16 bytes)
  if (tag.length !== 16) {
    throw new Error(`Invalid auth tag length: expected 16 bytes, got ${tag.length}`);
  }

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);

  try {
    return Buffer.concat([decipher.update(content), decipher.final()]).toString("utf8");
  } catch (e: any) {
    // AES-GCM auth tag mismatch → data tampered or wrong key
    throw new Error(
      `Decryption failed: authentication tag mismatch. ` +
      `The data may be corrupted or the wrong key was used. (${e.message})`
    );
  }
}

// ─── RSA-OAEP ────────────────────────────────────────────────────────────────
//
// Public keys in this system are stored as PEM strings ("-----BEGIN PUBLIC KEY-----...").
// The previous implementation expected base64-encoded DER (SPKI), which would
// fail for any key coming from the server.
//

/**
 * Encrypt plaintext using RSA-OAEP (SHA-256).
 * @param plaintext - string to encrypt (typically a 64-char hex AES key)
 * @param publicKeyPem - PEM-format public key ("-----BEGIN PUBLIC KEY-----...")
 * @returns base64-encoded RSA ciphertext
 */
export function encryptAsymmetric(plaintext: string, publicKeyPem: string): string {
  if (!publicKeyPem || typeof publicKeyPem !== "string") {
    throw new Error("encryptAsymmetric: publicKeyPem must be a non-empty PEM string.");
  }

  let publicKey: crypto.KeyObject;
  try {
    publicKey = crypto.createPublicKey({
      key: publicKeyPem,
      format: "pem",
      type: "spki",
    });
  } catch (e: any) {
    throw new Error(
      `encryptAsymmetric: Failed to parse public key as PEM. ` +
      `Ensure the key is in "-----BEGIN PUBLIC KEY-----" format. (${e.message})`
    );
  }

  const encrypted = crypto.publicEncrypt(
    {
      key: publicKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    Buffer.from(plaintext, "utf8")
  );
  return encrypted.toString("base64");
}

/**
 * Decrypt RSA-OAEP (SHA-256) ciphertext using the private key.
 * @param privateKeyPem - PEM-format private key ("-----BEGIN PRIVATE KEY-----...")
 * @param ciphertextBase64 - base64-encoded RSA ciphertext
 * @returns decrypted string (typically a 64-char hex AES key)
 */
export function decryptAsymmetric(privateKeyPem: string, ciphertextBase64: string): string {
  if (!privateKeyPem || typeof privateKeyPem !== "string") {
    throw new Error("decryptAsymmetric: privateKeyPem must be a non-empty PEM string.");
  }
  if (!ciphertextBase64 || typeof ciphertextBase64 !== "string") {
    throw new Error("decryptAsymmetric: ciphertextBase64 must be a non-empty base64 string.");
  }

  let privateKey: crypto.KeyObject;
  try {
    privateKey = crypto.createPrivateKey({
      key: privateKeyPem,
      format: "pem",
      type: "pkcs8",
    });
  } catch (e: any) {
    throw new Error(
      `decryptAsymmetric: Failed to parse private key as PEM PKCS8. ` +
      `Ensure the key is in "-----BEGIN PRIVATE KEY-----" format. (${e.message})`
    );
  }

  try {
    const decrypted = crypto.privateDecrypt(
      {
        key: privateKey,
        padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: "sha256",
      },
      Buffer.from(ciphertextBase64, "base64")
    );
    return decrypted.toString("utf8");
  } catch (e: any) {
    throw new Error(
      `decryptAsymmetric: RSA decryption failed. ` +
      `Wrong private key or corrupted ciphertext. (${e.message})`
    );
  }
}

// ─── Password-based Key Derivation ────────────────────────────────────────────────

/**
 * Derive a 64-char hex AES-256 key from a password using PBKDF2.
 * @param password - User password string
 * @param saltHex - 64-character hex string (32 bytes) salt
 * @returns 64-character hex string (32 bytes) derived key
 */
export function deriveKeyFromPassword(password: string, saltHex: string): string {
  const salt = Buffer.from(saltHex, "hex");
  const key = crypto.pbkdf2Sync(password, salt, 100000, 32, "sha256");
  return key.toString("hex");
}

/**
 * Import a PEM private key as a CryptoKey object (for web compatibility).
 * In Node.js, we just return the PEM string since we use crypto module directly.
 * @param privateKeyPem - PEM-format private key
 * @param extractable - Whether the key should be extractable (ignored in Node)
 * @returns The private key PEM string
 */
export function importPrivateKey(privateKeyPem: string, extractable: boolean): string {
  return privateKeyPem;
}
