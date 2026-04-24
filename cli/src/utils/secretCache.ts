import fs from "fs";
import path from "path";
import crypto from "crypto";
import { GLOBAL_CONFIG_DIR, ensureDirs, getUsablePrivateKey } from "./config";

const CACHE_DIR = path.join(GLOBAL_CONFIG_DIR, "cache");
const CACHE_TTL_SECONDS = Number(process.env.SYNKRYPT_SECRET_CACHE_TTL_SECONDS || "3600");

export type SecretCachePayload = {
  projectId: string;
  environment: string;
  secrets: Record<string, string>;
  cachedAt: number;
  expiresAt: number;
};

function getCacheFilePath(projectId: string, environment: string) {
  const safeProjectId = projectId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeEnv = environment.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(CACHE_DIR, `${safeProjectId}-${safeEnv}.json`);
}

function getEncryptionKey(): Buffer | null {
  const envKey = process.env.SYNKRYPT_SECRET_CACHE_KEY;
  if (envKey && envKey.length > 0) {
    // MED-03 FIX: Derive cache key from env var using PBKDF2 instead of raw SHA-256.
    // Raw SHA-256 is a fast hash; an attacker who steals the cache file and knows
    // the derivation input can crack the key nearly instantly.
    // PBKDF2 with 100,000 iterations adds meaningful work factor.
    return crypto.pbkdf2Sync(envKey, 'synkrypt-offline-cache-v1', 100000, 32, 'sha256');
  }

  try {
    const privateKey = getUsablePrivateKey();
    // MED-03 FIX: Apply PBKDF2 to the private key PEM as well.
    // If the private key is the derivation input, a fast SHA-256 means that
    // anyone with the private key can also decrypt all cache files immediately.
    return crypto.pbkdf2Sync(privateKey, 'synkrypt-offline-cache-v1', 100000, 32, 'sha256');
  } catch {
    return null;
  }
}

function encryptPayload(payload: SecretCachePayload): string {
  const key = getEncryptionKey();
  if (!key) throw new Error("Secret cache encryption key unavailable.");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({ iv: iv.toString("hex"), tag: tag.toString("hex"), content: encrypted.toString("hex") });
}

function decryptPayload(raw: string): SecretCachePayload {
  const key = getEncryptionKey();
  if (!key) throw new Error("Secret cache encryption key unavailable.");
  const data = JSON.parse(raw);
  const iv = Buffer.from(data.iv, "hex");
  const tag = Buffer.from(data.tag, "hex");
  const content = Buffer.from(data.content, "hex");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(content), decipher.final()]);
  return JSON.parse(decrypted.toString("utf8"));
}

export function saveSecretCache(
  projectId: string,
  environment: string,
  secrets: Record<string, string>,
): boolean {
  ensureDirs();
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

  const payload: SecretCachePayload = {
    projectId,
    environment,
    secrets,
    cachedAt: Date.now(),
    expiresAt: Date.now() + CACHE_TTL_SECONDS * 1000,
  };

  const cachePath = getCacheFilePath(projectId, environment);
  try {
    const encrypted = encryptPayload(payload);
    fs.writeFileSync(cachePath, encrypted, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function loadSecretCache(projectId: string, environment: string): SecretCachePayload | null {
  const cachePath = getCacheFilePath(projectId, environment);
  if (!fs.existsSync(cachePath)) return null;

  try {
    const raw = fs.readFileSync(cachePath, "utf8");
    const payload = decryptPayload(raw);
    if (Date.now() > payload.expiresAt) {
      fs.unlinkSync(cachePath);
      return null;
    }
    return payload;
  } catch {
    try { fs.unlinkSync(cachePath); } catch {};
    return null;
  }
}

export function clearSecretCache(projectId: string, environment: string) {
  const cachePath = getCacheFilePath(projectId, environment);
  if (fs.existsSync(cachePath)) fs.unlinkSync(cachePath);
}
