import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";

export const GLOBAL_CONFIG_DIR = path.join(os.homedir(), ".denv");
const SESSION_FILE = path.join(GLOBAL_CONFIG_DIR, "session.json");
const IDENTITY_FILE = path.join(GLOBAL_CONFIG_DIR, "identity.json");
const ENCRYPTION_KEY_FILE = path.join(GLOBAL_CONFIG_DIR, "encryption-key.json");
const LOCAL_CONFIG_DIR = ".denv";
const PROJECT_CONFIG = path.join(LOCAL_CONFIG_DIR, "config.json");

export type LinkedProject = {
  projectId: string;
  projectKey?: string;
  name?: string;
  organizationId?: string;
  offlineEnabled?: boolean;
};

export type WorkspaceConfig = {
  currentProjectId?: string;
  defaultEnvironment?: string;
  projects?: Record<string, LinkedProject>;
};

function isWindowsPlatform() {
  return process.platform === "win32";
}

function setSecureMode(filePath: string) {
  if (isWindowsPlatform()) return;
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // best effort; continue if the OS does not support chmod on this path
  }
}

function setSecureDirMode(dirPath: string) {
  if (isWindowsPlatform()) return;
  try {
    fs.chmodSync(dirPath, 0o700);
  } catch {
    // best effort
  }
}

export function ensureDirs() {
  if (!fs.existsSync(GLOBAL_CONFIG_DIR)) fs.mkdirSync(GLOBAL_CONFIG_DIR, { recursive: true });
  if (!fs.existsSync(LOCAL_CONFIG_DIR)) fs.mkdirSync(LOCAL_CONFIG_DIR, { recursive: true });
  setSecureDirMode(GLOBAL_CONFIG_DIR);
  setSecureDirMode(LOCAL_CONFIG_DIR);
}

function writeSecureFile(filePath: string, content: string) {
  fs.writeFileSync(filePath, content, { mode: isWindowsPlatform() ? 0o600 : 0o600 });
  setSecureMode(filePath);
}

function getLocalEncryptionKey(): Buffer {
  const envKey = process.env.DENV_IDENTITY_ENCRYPTION_KEY;
  if (envKey && envKey.length >= 32) {
    return crypto.pbkdf2Sync(envKey, "denv-local-identity-v1", 100000, 32, "sha256");
  }

  if (fs.existsSync(ENCRYPTION_KEY_FILE)) {
    try {
      const keyData = JSON.parse(fs.readFileSync(ENCRYPTION_KEY_FILE, "utf8"));
      const keyBuffer = Buffer.from(keyData.key, "hex");
      if (keyBuffer.length === 32) {
        return keyBuffer;
      }
    } catch {
      // Corrupted key file, regenerate
    }
  }

  const newKey = crypto.randomBytes(32);
  const keyData = { key: newKey.toString("hex"), createdAt: Date.now() };
  writeSecureFile(ENCRYPTION_KEY_FILE, JSON.stringify(keyData));
  setSecureMode(ENCRYPTION_KEY_FILE);
  return newKey;
}

function encryptWithLocalKey(plaintext: string): string {
  const key = getLocalEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    iv: iv.toString("hex"),
    content: encrypted.toString("hex"),
    tag: tag.toString("hex"),
  });
}

function decryptWithLocalKey(encryptedJson: string): string {
  const key = getLocalEncryptionKey();
  const data = JSON.parse(encryptedJson);
  const iv = Buffer.from(data.iv, "hex");
  const content = Buffer.from(data.content, "hex");
  const tag = Buffer.from(data.tag, "hex");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(content), decipher.final()]).toString("utf8");
}

export function saveSession(token: string) {
  ensureDirs();
  // SECURITY FIX: Encrypt session token at rest (parity with identity storage)
  const encrypted = encryptWithLocalKey(JSON.stringify({ token }));
  writeSecureFile(SESSION_FILE, JSON.stringify({ encrypted: true, data: encrypted }, null, 2));
}

export function getSession(): string {
  const envToken = process.env.DENV_SESSION_TOKEN;
  if (envToken) return envToken;

  if (!fs.existsSync(SESSION_FILE)) {
    throw new Error("Not logged in. Run 'denv login' first.");
  }

  setSecureMode(SESSION_FILE);
  const raw = fs.readFileSync(SESSION_FILE, "utf8");
  const parsed = JSON.parse(raw);

  // Handle both encrypted (new) and legacy plaintext format
  if (parsed.encrypted && parsed.data) {
    try {
      const decrypted = decryptWithLocalKey(parsed.data);
      return JSON.parse(decrypted).token;
    } catch (e: any) {
      throw new Error(`Failed to decrypt session: ${e.message}. Please run 'denv login' again.`);
    }
  }

  // Legacy plaintext fallback (migration path)
  return parsed.token;
}

export function getIdentity() {
  const envKey = process.env.DENV_PRIVATE_KEY;
  if (envKey) {
    return { privateKey: envKey };
  }

  if (!fs.existsSync(IDENTITY_FILE)) return null;
  setSecureMode(IDENTITY_FILE);
  const raw = fs.readFileSync(IDENTITY_FILE, "utf8");
  const parsed = JSON.parse(raw);

  if (parsed.encrypted && parsed.encrypted === true) {
    try {
      const decrypted = decryptWithLocalKey(parsed.data);
      return JSON.parse(decrypted);
    } catch (e: any) {
      throw new Error(`Failed to decrypt identity file: ${e.message}. Try logging in again.`);
    }
  }

  return parsed;
}

export function saveIdentity(identity: { privateKey: string; publicKey?: string }) {
  ensureDirs();
  const plaintext = JSON.stringify(identity);
  const encrypted = encryptWithLocalKey(plaintext);
  const wrapper = { encrypted: true, data: encrypted };
  writeSecureFile(IDENTITY_FILE, JSON.stringify(wrapper, null, 2));
}

export function getUsablePrivateKey() {
  const identity = getIdentity();
  if (!identity?.privateKey) {
    throw new Error("Private key not found. Please log in again.");
  }
  return identity.privateKey;
}

export function getProjectConfig(): WorkspaceConfig | null {
  if (!fs.existsSync(PROJECT_CONFIG)) return null;
  try {
    return JSON.parse(fs.readFileSync(PROJECT_CONFIG, "utf8"));
  } catch (err: any) {
    throw new Error(`Failed to read workspace config at ${PROJECT_CONFIG}: ${err.message}`);
  }
}

export function setProjectConfig(update: Partial<WorkspaceConfig>) {
  ensureDirs();
  const existingConfig = getProjectConfig() || {};
  const nextConfig: WorkspaceConfig = {
    ...existingConfig,
    ...update,
    projects: {
      ...(existingConfig.projects || {}),
      ...(update.projects || {}),
    },
  };
  fs.writeFileSync(PROJECT_CONFIG, JSON.stringify(nextConfig, null, 2));
}

export function linkProject(project: LinkedProject) {
  ensureDirs();
  const existingConfig = getProjectConfig() || {};
  const nextProjects = {
    ...(existingConfig.projects || {}),
    [project.projectId]: project,
  };
  setProjectConfig({
    projects: nextProjects,
    currentProjectId: project.projectId,
  });
}

export function setProjectOfflineEnabled(projectId: string, offlineEnabled: boolean) {
  const config = getProjectConfig();
  if (!config?.projects?.[projectId]) {
    throw new Error(
      `Project '${projectId}' is not linked. Use 'DENV context list' or 'DENV use <projectKey>' first.`,
    );
  }

  setProjectConfig({
    projects: {
      [projectId]: {
        ...config.projects[projectId],
        offlineEnabled,
      },
    },
  });
}

export function setCurrentProject(projectId: string) {
  const config = getProjectConfig();
  if (!config?.projects?.[projectId]) {
    throw new Error(
      `Project '${projectId}' is not linked. Use 'DENV use <projectKey>' to add it first or 'DENV context list' to view linked projects.`,
    );
  }
  setProjectConfig({ currentProjectId: projectId });
}

export function getLinkedProjects(): Record<string, LinkedProject> {
  return getProjectConfig()?.projects || {};
}

export function getCurrentProjectId(): string | undefined {
  return getProjectConfig()?.currentProjectId;
}

export function getDefaultEnvironment(): string | undefined {
  return getProjectConfig()?.defaultEnvironment;
}

export function deleteSession() {
  if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE);
}

export function requireProjectConfig() {
  const config = getProjectConfig();
  if (!config?.currentProjectId) {
    throw new Error(
      "Project not configured. Run 'DENV use <projectKey>' to link a project or 'DENV context use <projectId>' to select a linked project.",
    );
  }

  const project = config.projects?.[config.currentProjectId];
  if (!project) {
    throw new Error(
      "The selected project is missing from workspace config. Run 'DENV context list' to inspect linked projects.",
    );
  }
  return project;
}
