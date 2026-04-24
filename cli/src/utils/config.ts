import fs from "fs";
import path from "path";
import os from "os";

export const GLOBAL_CONFIG_DIR = path.join(os.homedir(), ".denv");
const SESSION_FILE = path.join(GLOBAL_CONFIG_DIR, "session.json");
const IDENTITY_FILE = path.join(GLOBAL_CONFIG_DIR, "identity.json");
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

export function saveSession(token: string) {
  ensureDirs();
  writeSecureFile(SESSION_FILE, JSON.stringify({ token }, null, 2));
}

export function getSession(): string {
  const envToken = process.env.DENV_SESSION_TOKEN;
  if (envToken) return envToken;

  if (!fs.existsSync(SESSION_FILE)) {
    throw new Error("Not logged in. Run 'denv login' first.");
  }

  setSecureMode(SESSION_FILE);
  return JSON.parse(fs.readFileSync(SESSION_FILE, "utf8")).token;
}

export function getIdentity() {
  const envKey = process.env.DENV_PRIVATE_KEY;
  if (envKey) {
    return { privateKey: envKey };
  }

  if (!fs.existsSync(IDENTITY_FILE)) return null;
  setSecureMode(IDENTITY_FILE);
  return JSON.parse(fs.readFileSync(IDENTITY_FILE, "utf8"));
}

export function saveIdentity(identity: { privateKey: string; publicKey?: string }) {
  ensureDirs();
  writeSecureFile(IDENTITY_FILE, JSON.stringify(identity, null, 2));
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
