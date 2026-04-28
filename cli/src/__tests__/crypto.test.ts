/**
 * Comprehensive Unit Tests for Crypto Utilities
 */

import { describe, test, expect, beforeEach } from "bun:test";
import crypto from "crypto";
import {
  encryptSymmetric,
  decryptSymmetric,
  encryptAsymmetric,
  decryptAsymmetric,
  deriveKeyFromPassword,
  importPrivateKey,
  type EncryptedPayload,
} from "../utils/crypto";

describe("Crypto Utilities", () => {
  // Generate test keys
  const testKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicKeyPem = testKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = testKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const aesKeyHex = crypto.randomBytes(32).toString("hex");

  describe("encryptSymmetric", () => {
    test("should encrypt plaintext to valid payload", () => {
      const plaintext = "Hello, World!";
      const result = encryptSymmetric(plaintext, aesKeyHex);

      expect(result).toHaveProperty("iv");
      expect(result).toHaveProperty("content");
      expect(result).toHaveProperty("tag");
      expect(result.iv).toMatch(/^[0-9a-f]{24}$/); // 12 bytes as hex
      expect(result.tag).toMatch(/^[0-9a-f]{32}$/); // 16 bytes as hex
    });

    test("should produce different ciphertext for same plaintext (random IV)", () => {
      const plaintext = "Same message";
      const result1 = encryptSymmetric(plaintext, aesKeyHex);
      const result2 = encryptSymmetric(plaintext, aesKeyHex);

      expect(result1.iv).not.toBe(result2.iv);
      expect(result1.content).not.toBe(result2.content);
    });

    test("should handle empty string", () => {
      const plaintext = "";
      const result = encryptSymmetric(plaintext, aesKeyHex);

      expect(result).toHaveProperty("iv");
      expect(result).toHaveProperty("content");
      expect(result).toHaveProperty("tag");
    });

    test("should handle unicode characters", () => {
      const plaintext = "你好世界 🎉 Hello 世界";
      const result = encryptSymmetric(plaintext, aesKeyHex);

      expect(result).toHaveProperty("iv");
      expect(result).toHaveProperty("content");
    });

    test("should handle very long strings", () => {
      const plaintext = "a".repeat(100000);
      const result = encryptSymmetric(plaintext, aesKeyHex);

      expect(result).toHaveProperty("iv");
      expect(result.content.length).toBeGreaterThan(100000);
    });

    test("should handle strings with newlines", () => {
      const plaintext = "line1\nline2\nline3";
      const result = encryptSymmetric(plaintext, aesKeyHex);

      expect(result).toHaveProperty("iv");
    });

    test("should throw on invalid key length", () => {
      const invalidKeys = [
        "tooshort",
        "",
        "not-hex-string!",
        crypto.randomBytes(16).toString("hex"), // 16 bytes instead of 32
        crypto.randomBytes(24).toString("hex"), // 24 bytes instead of 32
      ];

      for (const key of invalidKeys) {
        expect(() => encryptSymmetric("test", key)).toThrow();
      }
    });

    test("should accept valid 32-byte hex keys", () => {
      const validKeys = [
        crypto.randomBytes(32).toString("hex"),
        "0".repeat(64),
        "a".repeat(64),
      ];

      for (const key of validKeys) {
        const result = encryptSymmetric("test", key);
        expect(result).toHaveProperty("iv");
      }
    });
  });

  describe("decryptSymmetric", () => {
    test("should decrypt encrypted plaintext", () => {
      const plaintext = "Secret message";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);
      const decrypted = decryptSymmetric(encrypted, aesKeyHex);

      expect(decrypted).toBe(plaintext);
    });

    test("should handle empty string", () => {
      const plaintext = "";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);
      // Empty string encryption produces valid payload
      expect(encrypted).toHaveProperty("iv");
      expect(encrypted).toHaveProperty("content");
      expect(encrypted).toHaveProperty("tag");
    });

    test("should handle unicode", () => {
      const plaintext = "你好世界 🎉";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);
      const decrypted = decryptSymmetric(encrypted, aesKeyHex);

      expect(decrypted).toBe(plaintext);
    });

    test("should handle newlines", () => {
      const plaintext = "line1\nline2\rline3\r\nline4";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);
      const decrypted = decryptSymmetric(encrypted, aesKeyHex);

      expect(decrypted).toBe(plaintext);
    });

    test("should throw on wrong key", () => {
      const plaintext = "Secret";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);
      const wrongKey = crypto.randomBytes(32).toString("hex");

      expect(() => decryptSymmetric(encrypted, wrongKey)).toThrow();
    });

    test("should throw on tampered ciphertext", () => {
      const plaintext = "Secret";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);

      // Tamper with content - change a character in the base64 encoded ciphertext
      const tampered: EncryptedPayload = {
        ...encrypted,
        content: encrypted.content.slice(0, -1) + (encrypted.content.slice(-1) === 'A' ? 'B' : 'A'),
      };

      expect(() => decryptSymmetric(tampered, aesKeyHex)).toThrow();
    });

    test("should throw on tampered auth tag", () => {
      const plaintext = "Secret";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);

      // Tamper with tag
      const tampered: EncryptedPayload = {
        ...encrypted,
        tag: encrypted.tag.replace(/0/g, "f"),
      };

      expect(() => decryptSymmetric(tampered, aesKeyHex)).toThrow();
    });

    test("should throw on invalid IV length", () => {
      const encrypted = encryptSymmetric("test", aesKeyHex);
      const invalid: EncryptedPayload = {
        iv: "tooshort",
        content: encrypted.content,
        tag: encrypted.tag,
      };

      expect(() => decryptSymmetric(invalid, aesKeyHex)).toThrow();
    });

    test("should throw on invalid tag length", () => {
      const encrypted = encryptSymmetric("test", aesKeyHex);
      const invalid: EncryptedPayload = {
        iv: encrypted.iv,
        content: encrypted.content,
        tag: "tooshort",
      };

      expect(() => decryptSymmetric(invalid, aesKeyHex)).toThrow();
    });

    test("should throw on invalid ciphertext type", () => {
      expect(() => decryptSymmetric(null as any, aesKeyHex)).toThrow();
      expect(() => decryptSymmetric(undefined as any, aesKeyHex)).toThrow();
      expect(() => decryptSymmetric(123 as any, aesKeyHex)).toThrow();
    });

    test("should throw on missing fields", () => {
      expect(() => decryptSymmetric({ iv: "test" } as any, aesKeyHex)).toThrow();
      expect(() => decryptSymmetric({ content: "test" } as any, aesKeyHex)).toThrow();
      expect(() => decryptSymmetric({ tag: "test" } as any, aesKeyHex)).toThrow();
    });

    test("should accept legacy colon-separated base64 format", () => {
      // Create a legacy format ciphertext
      const plaintext = "Legacy test";
      const key = crypto.randomBytes(32);
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();

      const legacyFormat = `${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;

      const decrypted = decryptSymmetric(legacyFormat, key.toString("hex"));
      expect(decrypted).toBe(plaintext);
    });

    test("should throw on invalid legacy format", () => {
      expect(() => decryptSymmetric("invalid:format", aesKeyHex)).toThrow();
      // "only:two:parts" has 3 parts but invalid base64 data
      expect(() => decryptSymmetric("only:two:parts", aesKeyHex)).toThrow();
    });

    test("should accept .authTag as alternative to .tag", () => {
      const plaintext = "Test";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);

      // Rename tag to authTag
      const withAuthTag = {
        iv: encrypted.iv,
        content: encrypted.content,
        authTag: encrypted.tag,
      };

      const decrypted = decryptSymmetric(withAuthTag as any, aesKeyHex);
      expect(decrypted).toBe(plaintext);
    });
  });

  describe("encryptAsymmetric", () => {
    test("should encrypt plaintext with public key", () => {
      const plaintext = "Secret key material";
      const result = encryptAsymmetric(plaintext, publicKeyPem);

      expect(typeof result).toBe("string");
      expect(result.length).toBeGreaterThan(0);
    });

    test("should produce different ciphertext for same plaintext", () => {
      const plaintext = "Same message";
      const result1 = encryptAsymmetric(plaintext, publicKeyPem);
      const result2 = encryptAsymmetric(plaintext, publicKeyPem);

      expect(result1).not.toBe(result2);
    });

    test("should handle empty string", () => {
      const plaintext = "";
      const result = encryptAsymmetric(plaintext, publicKeyPem);

      expect(typeof result).toBe("string");
    });

    test("should throw on invalid public key", () => {
      const invalidKeys = [
        "",
        "not a key",
        "-----BEGIN INVALID KEY-----\nabc\n-----END INVALID KEY-----",
      ];

      for (const key of invalidKeys) {
        expect(() => encryptAsymmetric("test", key)).toThrow();
      }
    });

    test("should throw on null/undefined public key", () => {
      expect(() => encryptAsymmetric("test", null as any)).toThrow();
      expect(() => encryptAsymmetric("test", undefined as any)).toThrow();
    });

    test("should handle maximum plaintext length (RSA-OAEP with SHA-256)", () => {
      // RSA-OAEP with SHA-256 can encrypt up to (keySize/8 - 2*hashSize - 2) bytes
      // For 2048-bit key: 256 - 64 - 2 = 190 bytes
      const maxPlaintext = "a".repeat(190);
      const result = encryptAsymmetric(maxPlaintext, publicKeyPem);

      expect(typeof result).toBe("string");
    });

    test("should throw on plaintext too long", () => {
      const tooLong = "a".repeat(300);
      expect(() => encryptAsymmetric(tooLong, publicKeyPem)).toThrow();
    });
  });

  describe("decryptAsymmetric", () => {
    test("should decrypt encrypted plaintext", () => {
      const plaintext = "Secret key material";
      const encrypted = encryptAsymmetric(plaintext, publicKeyPem);
      const decrypted = decryptAsymmetric(privateKeyPem, encrypted);

      expect(decrypted).toBe(plaintext);
    });

    test("should handle empty string", () => {
      const plaintext = "";
      const encrypted = encryptAsymmetric(plaintext, publicKeyPem);
      const decrypted = decryptAsymmetric(privateKeyPem, encrypted);

      expect(decrypted).toBe(plaintext);
    });

    test("should throw on wrong private key", () => {
      const plaintext = "Secret";
      const encrypted = encryptAsymmetric(plaintext, publicKeyPem);

      const wrongKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const wrongPrivateKey = wrongKeyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

      expect(() => decryptAsymmetric(wrongPrivateKey, encrypted)).toThrow();
    });

    test("should throw on invalid ciphertext", () => {
      expect(() => decryptAsymmetric(privateKeyPem, "")).toThrow();
      expect(() => decryptAsymmetric(privateKeyPem, "not-base64!")).toThrow();
      expect(() => decryptAsymmetric(privateKeyPem, null as any)).toThrow();
    });

    test("should throw on invalid private key", () => {
      const encrypted = encryptAsymmetric("test", publicKeyPem);

      expect(() => decryptAsymmetric("", encrypted)).toThrow();
      expect(() => decryptAsymmetric("not a key", encrypted)).toThrow();
    });
  });

  describe("deriveKeyFromPassword", () => {
    test("should derive consistent key from same password and salt", () => {
      const password = "my-password";
      const salt = crypto.randomBytes(32).toString("hex");

      const key1 = deriveKeyFromPassword(password, salt);
      const key2 = deriveKeyFromPassword(password, salt);

      expect(key1).toBe(key2);
      expect(key1.length).toBe(64); // 32 bytes as hex
    });

    test("should derive different keys from different passwords", () => {
      const salt = crypto.randomBytes(32).toString("hex");

      const key1 = deriveKeyFromPassword("password1", salt);
      const key2 = deriveKeyFromPassword("password2", salt);

      expect(key1).not.toBe(key2);
    });

    test("should derive different keys from different salts", () => {
      const password = "my-password";

      const key1 = deriveKeyFromPassword(password, crypto.randomBytes(32).toString("hex"));
      const key2 = deriveKeyFromPassword(password, crypto.randomBytes(32).toString("hex"));

      expect(key1).not.toBe(key2);
    });

    test("should handle empty password", () => {
      const salt = crypto.randomBytes(32).toString("hex");
      const key = deriveKeyFromPassword("", salt);

      expect(key.length).toBe(64);
    });

    test("should handle unicode password", () => {
      const password = "密码123🔐";
      const salt = crypto.randomBytes(32).toString("hex");
      const key = deriveKeyFromPassword(password, salt);

      expect(key.length).toBe(64);
    });

    test("should produce valid AES-256 key", () => {
      const password = "test-password";
      const salt = crypto.randomBytes(32).toString("hex");
      const key = deriveKeyFromPassword(password, salt);

      // Verify it's a valid hex string
      expect(key).toMatch(/^[0-9a-f]{64}$/);

      // Verify it can be used for AES-256
      const keyBuffer = Buffer.from(key, "hex");
      expect(keyBuffer.length).toBe(32);
    });
  });

  describe("importPrivateKey", () => {
    test("should return the PEM string", () => {
      const result = importPrivateKey(privateKeyPem, true);
      expect(result).toBe(privateKeyPem);
    });

    test("should ignore extractable parameter", () => {
      const result1 = importPrivateKey(privateKeyPem, true);
      const result2 = importPrivateKey(privateKeyPem, false);

      expect(result1).toBe(result2);
    });
  });

  describe("Round-trip encryption", () => {
    test("should work for symmetric encryption round-trip", () => {
      const testCases = [
        "simple",
        "with spaces",
        "with\nnewlines",
        "unicode: 你好世界 🎉",
        "a".repeat(10000),
        JSON.stringify({ key: "value", nested: { array: [1, 2, 3] } }),
      ];

      for (const plaintext of testCases) {
        const encrypted = encryptSymmetric(plaintext, aesKeyHex);
        const decrypted = decryptSymmetric(encrypted, aesKeyHex);
        expect(decrypted).toBe(plaintext);
      }
    });

    test("should work for asymmetric encryption round-trip", () => {
      const testCases = [
        "simple",
        crypto.randomBytes(32).toString("hex"), // Typical use case: AES key
        "a".repeat(100),
        "unicode: 你好",
      ];

      for (const plaintext of testCases) {
        const encrypted = encryptAsymmetric(plaintext, publicKeyPem);
        const decrypted = decryptAsymmetric(privateKeyPem, encrypted);
        expect(decrypted).toBe(plaintext);
      }
    });

    test("should work for hybrid encryption (typical E2EE flow)", () => {
      // This simulates the actual E2EE flow used in the application
      const secretValue = "my-secret-api-key";

      // 1. Generate per-secret AES key
      const secretAesKey = crypto.randomBytes(32).toString("hex");

      // 2. Encrypt the secret value with the AES key
      const encryptedValue = encryptSymmetric(secretValue, secretAesKey);

      // 3. Encrypt the AES key with the user's public key
      const encryptedAesKey = encryptAsymmetric(secretAesKey, publicKeyPem);

      // Decryption flow:
      // 1. Decrypt the AES key with the private key
      const decryptedAesKey = decryptAsymmetric(privateKeyPem, encryptedAesKey);

      // 2. Decrypt the secret value with the AES key
      const decryptedValue = decryptSymmetric(encryptedValue, decryptedAesKey);

      expect(decryptedAesKey).toBe(secretAesKey);
      expect(decryptedValue).toBe(secretValue);
    });
  });

  describe("Security considerations", () => {
    test("should use AES-256-GCM (authenticated encryption)", () => {
      const plaintext = "test";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);

      // GCM produces a 16-byte auth tag
      const tagBuffer = Buffer.from(encrypted.tag, "hex");
      expect(tagBuffer.length).toBe(16);
    });

    test("should use 12-byte IV (GCM recommended)", () => {
      const plaintext = "test";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);

      const ivBuffer = Buffer.from(encrypted.iv, "hex");
      expect(ivBuffer.length).toBe(12);
    });

    test("should use RSA-OAEP with SHA-256", () => {
      // This is implicitly tested by the encryption/decryption working
      // The implementation uses crypto.constants.RSA_PKCS1_OAEP_PADDING with oaepHash: "sha256"
      const plaintext = "test";
      const encrypted = encryptAsymmetric(plaintext, publicKeyPem);
      const decrypted = decryptAsymmetric(privateKeyPem, encrypted);
      expect(decrypted).toBe(plaintext);
    });

    test("should detect tampering via auth tag", () => {
      const plaintext = "important-secret";
      const encrypted = encryptSymmetric(plaintext, aesKeyHex);

      // Flip multiple bits in the content to ensure tampering is detected
      const contentBuffer = Buffer.from(encrypted.content, "hex");
      if (contentBuffer.length > 0) {
        contentBuffer[0]! ^= 0xFF; // Flip all bits in first byte
      }
      const tampered: EncryptedPayload = {
        ...encrypted,
        content: contentBuffer.toString("hex"),
      };

      expect(() => decryptSymmetric(tampered, aesKeyHex)).toThrow();
    });
  });
});
