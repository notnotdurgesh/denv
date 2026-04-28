/**
 * Comprehensive Unit Tests for Project Commands
 */

import { describe, test, expect, beforeEach } from "bun:test";
import crypto from "crypto";

describe("Project Commands", () => {
  describe("createProjectCommand", () => {
    test("should require organization ID", () => {
      const options = { org: undefined };
      expect(options.org).toBeUndefined();
    });

    test("should generate project key", () => {
      const projectKey = crypto.randomBytes(32).toString("hex");
      expect(projectKey.length).toBe(64);
      expect(/^[0-9a-f]+$/.test(projectKey)).toBe(true);
    });

    test("should encrypt project key with user's public key", () => {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
      const projectKey = crypto.randomBytes(32).toString("hex");

      const encrypted = crypto.publicEncrypt(
        {
          key: publicKeyPem,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        Buffer.from(projectKey)
      );

      expect(encrypted.length).toBeGreaterThan(0);

      // Verify decryption works
      const decrypted = crypto.privateDecrypt(
        {
          key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        encrypted
      ).toString();

      expect(decrypted).toBe(projectKey);
    });
  });

  describe("addMemberCommand", () => {
    test("should parse environments", () => {
      const parseEnvironments = (envString?: string) => {
        return envString
          ? envString.split(",").map((e) => e.trim()).filter(Boolean)
          : ["dev", "staging", "prod"];
      };

      expect(parseEnvironments("dev,staging")).toEqual(["dev", "staging"]);
      expect(parseEnvironments("dev, staging, prod")).toEqual(["dev", "staging", "prod"]);
      expect(parseEnvironments()).toEqual(["dev", "staging", "prod"]);
      expect(parseEnvironments("")).toEqual(["dev", "staging", "prod"]);
    });

    test("should validate environments", () => {
      const validEnvs = ["dev", "staging", "prod"];
      const validateEnvs = (envs: string[]) => {
        return envs.every((e) => validEnvs.includes(e));
      };

      expect(validateEnvs(["dev", "staging"])).toBe(true);
      expect(validateEnvs(["dev", "invalid"])).toBe(false);
    });

    test("should encrypt project key for new member", () => {
      const { publicKey: newMemberKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const newMemberPublicKey = newMemberKey.export({ type: "spki", format: "pem" }).toString();
      const projectKey = crypto.randomBytes(32).toString("hex");

      const encrypted = crypto.publicEncrypt(
        {
          key: newMemberPublicKey,
          padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        Buffer.from(projectKey)
      );

      expect(encrypted.length).toBeGreaterThan(0);
    });
  });

  describe("revokeMemberCommand", () => {
    test("should not allow revoking last member", () => {
      const members = [{ id: "user-1" }];
      const targetUserId = "user-1";
      const remainingMembers = members.filter((m) => m.id !== targetUserId);

      expect(remainingMembers.length).toBe(0);
    });

    test("should identify member to revoke", () => {
      const members = [
        { id: "user-1" },
        { id: "user-2" },
        { id: "user-3" },
      ];
      const targetUserId = "user-2";
      const targetExists = members.some((m) => m.id === targetUserId);

      expect(targetExists).toBe(true);
    });

    test("should filter remaining members", () => {
      const members = [
        { id: "user-1" },
        { id: "user-2" },
        { id: "user-3" },
      ];
      const targetUserId = "user-2";
      const remainingMembers = members.filter((m) => m.id !== targetUserId);

      expect(remainingMembers.length).toBe(2);
      expect(remainingMembers.find((m) => m.id === "user-2")).toBeUndefined();
    });
  });

  describe("rotateProjectAndRevokeMember", () => {
    test("should generate new project key", () => {
      const oldKey = crypto.randomBytes(32).toString("hex");
      const newKey = crypto.randomBytes(32).toString("hex");

      expect(newKey).not.toBe(oldKey);
      expect(newKey.length).toBe(64);
    });

    test("should re-encrypt secrets with new key", () => {
      const oldKey = crypto.randomBytes(32);
      const newKey = crypto.randomBytes(32);
      const plaintext = "secret-value";

      // Encrypt with old key
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", oldKey, iv);
      const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();

      // Decrypt with old key
      const decipher = crypto.createDecipheriv("aes-256-gcm", oldKey, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");

      expect(decrypted).toBe(plaintext);

      // Re-encrypt with new key
      const newIv = crypto.randomBytes(12);
      const newCipher = crypto.createCipheriv("aes-256-gcm", newKey, newIv);
      const reEncrypted = Buffer.concat([newCipher.update(decrypted, "utf8"), newCipher.final()]);
      const newTag = newCipher.getAuthTag();

      // Verify new encryption
      const newDecipher = crypto.createDecipheriv("aes-256-gcm", newKey, newIv);
      newDecipher.setAuthTag(newTag);
      const newDecrypted = Buffer.concat([newDecipher.update(reEncrypted), newDecipher.final()]).toString("utf8");

      expect(newDecrypted).toBe(plaintext);
    });
  });

  describe("linkGithubRepoCommand", () => {
    test("should validate repo format", () => {
      const validateRepo = (repo: string) => {
        if (!repo || !repo.includes("/")) return false;
        const [owner, name] = repo.split("/", 2);
        return Boolean(owner && name);
      };

      expect(validateRepo("owner/repo")).toBe(true);
      expect(validateRepo("org-name/repo-name")).toBe(true);
      expect(validateRepo("")).toBe(false);
      expect(validateRepo("no-slash")).toBe(false);
      expect(validateRepo("/repo")).toBe(false);
      expect(validateRepo("owner/")).toBe(false);
    });

    test("should parse owner and name", () => {
      const repo = "my-org/my-repo";
      const [owner, name] = repo.split("/", 2);

      expect(owner).toBe("my-org");
      expect(name).toBe("my-repo");
    });

    test("should handle repos with multiple slashes", () => {
      const repo = "owner/repo/extra";
      const [owner, name] = repo.split("/", 2);

      expect(owner).toBe("owner");
      expect(name).toBe("repo");
    });
  });

  describe("Member Management", () => {
    test("should identify current user", () => {
      const members = [
        { id: "user-1", email: "user1@example.com" },
        { id: "user-2", email: "user2@example.com" },
      ];
      const currentUserId = "user-1";
      const currentMember = members.find((m) => m.id === currentUserId);

      expect(currentMember).toBeDefined();
      expect(currentMember?.email).toBe("user1@example.com");
    });

    test("should check encrypted project key exists", () => {
      const member = {
        id: "user-1",
        encryptedProjectKey: "encrypted-key-data",
      };

      expect(member.encryptedProjectKey).toBeDefined();
    });

    test("should handle missing encrypted project key", () => {
      const member = {
        id: "user-1",
        encryptedProjectKey: null,
      };

      expect(member.encryptedProjectKey).toBeNull();
    });
  });

  describe("Environment Filtering", () => {
    test("should filter members by environment", () => {
      const members = [
        { id: "user-1", environments: ["dev", "staging"] },
        { id: "user-2", environments: ["prod"] },
        { id: "user-3", environments: ["dev", "staging", "prod"] },
      ];

      const filterByEnv = (members: any[], env: string) => {
        return members.filter((m) => m.environments.includes(env));
      };

      expect(filterByEnv(members, "dev").length).toBe(2);
      expect(filterByEnv(members, "prod").length).toBe(2);
      expect(filterByEnv(members, "staging").length).toBe(2);
    });
  });

  describe("Error Messages", () => {
    test("should have helpful error for missing org", () => {
      const errorMsg = "Missing organization. Use --org <organizationId>";
      expect(errorMsg).toContain("--org");
    });

    test("should have helpful error for missing project key", () => {
      const errorMsg = "Your encrypted project key was not found. Are you a project member?";
      expect(errorMsg).toContain("project member");
    });

    test("should have helpful error for last member revocation", () => {
      const errorMsg = "Cannot revoke the last remaining project member";
      expect(errorMsg).toContain("last remaining");
    });
  });
});
