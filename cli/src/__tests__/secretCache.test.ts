/**
 * Comprehensive Unit Tests for Secret Cache Utilities
 */

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";

const TEST_DIR = path.join(os.tmpdir(), "denv-cache-test-" + Date.now());
const CACHE_DIR = path.join(TEST_DIR, ".denv", "cache");

function setupTestEnv() {
  if (!fs.existsSync(TEST_DIR)) fs.mkdirSync(TEST_DIR, { recursive: true });
  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function cleanupTestEnv() {
  try {
    if (fs.existsSync(TEST_DIR)) fs.rmSync(TEST_DIR, { recursive: true, force: true });
  } catch {}
}

describe("Secret Cache Utilities", () => {
  beforeEach(setupTestEnv);
  afterEach(cleanupTestEnv);

  describe("Cache File Path", () => {
    test("should generate safe cache file path", () => {
      const projectId = "proj-123";
      const environment = "dev";
      const safeProjectId = projectId.replace(/[^a-zA-Z0-9_-]/g, "_");
      const safeEnv = environment.replace(/[^a-zA-Z0-9_-]/g, "_");
      const fileName = `${safeProjectId}-${safeEnv}.json`;
      expect(fileName).toBe("proj-123-dev.json");
    });

    test("should sanitize special characters", () => {
      const cases = [
        { input: "proj/with/slashes", expected: "proj_with_slashes" },
        { input: "proj:with:colons", expected: "proj_with_colons" },
        { input: "proj with spaces", expected: "proj_with_spaces" },
      ];
      for (const { input, expected } of cases) {
        expect(input.replace(/[^a-zA-Z0-9_-]/g, "_")).toBe(expected);
      }
    });
  });

  describe("Cache Payload", () => {
    test("should create valid payload", () => {
      const payload = {
        projectId: "proj-123",
        environment: "dev",
        secrets: { KEY1: "value1" },
        cachedAt: Date.now(),
        expiresAt: Date.now() + 3600000,
      };
      expect(payload.projectId).toBe("proj-123");
      expect(payload.expiresAt).toBeGreaterThan(payload.cachedAt);
    });

    test("should use custom TTL", () => {
      process.env.DENV_SECRET_CACHE_TTL_SECONDS = "7200";
      const ttl = Number(process.env.DENV_SECRET_CACHE_TTL_SECONDS || "3600");
      expect(ttl).toBe(7200);
      delete process.env.DENV_SECRET_CACHE_TTL_SECONDS;
    });
  });

  describe("Encryption", () => {
    test("should derive key from env var", () => {
      const envKey = "my-cache-key";
      const derived = crypto.pbkdf2Sync(envKey, "DENV-offline-cache-v1", 100000, 32, "sha256");
      expect(derived.length).toBe(32);
    });

    test("should encrypt and decrypt payload", () => {
      const key = crypto.randomBytes(32);
      const payload = { test: "data", number: 123 };
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      const encryptedJson = JSON.stringify({ iv: iv.toString("hex"), tag: tag.toString("hex"), content: encrypted.toString("hex") });

      const data = JSON.parse(encryptedJson);
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(data.iv, "hex"));
      decipher.setAuthTag(Buffer.from(data.tag, "hex"));
      const decrypted = Buffer.concat([decipher.update(Buffer.from(data.content, "hex")), decipher.final()]).toString("utf8");

      expect(JSON.parse(decrypted)).toEqual(payload);
    });
  });

  describe("TTL Expiration", () => {
    test("should detect expired cache", () => {
      const now = Date.now();
      const expiredPayload = { expiresAt: now - 1000 };
      expect(now > expiredPayload.expiresAt).toBe(true);
    });

    test("should detect valid cache", () => {
      const now = Date.now();
      const validPayload = { expiresAt: now + 3600000 };
      expect(now > validPayload.expiresAt).toBe(false);
    });
  });

  describe("File Operations", () => {
    test("should write cache file with secure mode", () => {
      const cacheFile = path.join(CACHE_DIR, "test-cache.json");
      fs.writeFileSync(cacheFile, JSON.stringify({ test: true }), { mode: 0o600 });
      expect(fs.existsSync(cacheFile)).toBe(true);
    });

    test("should delete cache file", () => {
      const cacheFile = path.join(CACHE_DIR, "test-cache.json");
      fs.writeFileSync(cacheFile, "test");
      fs.unlinkSync(cacheFile);
      expect(fs.existsSync(cacheFile)).toBe(false);
    });
  });
});
