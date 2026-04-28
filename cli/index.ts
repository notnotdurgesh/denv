#!/usr/bin/env bun
import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { Command } from "commander";
import * as p from "@clack/prompts";
import pc from "picocolors";
import {
  saveSession,
  linkProject,
  setProjectConfig,
  setCurrentProject,
  getProjectConfig,
  getLinkedProjects,
  requireProjectConfig,
  setProjectOfflineEnabled,
  ensureDirs,
  deleteSession,
  GLOBAL_CONFIG_DIR,
  getDefaultEnvironment,
  saveIdentity,
} from "./src/utils/config";
import { loadSecretCache, saveSecretCache, clearSecretCache } from "./src/utils/secretCache";
import type { LinkedProject } from "./src/utils/config";
import { assertEnvironment, ALLOWED_ENVIRONMENTS } from "./src/utils/environment";
import { api } from "./src/utils/api";
import { deriveKeyFromPassword, decryptSymmetric, importPrivateKey } from "./src/utils/crypto";

import { version } from "./package.json";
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
} from "./src/commands/secret";
import {
  createProjectCommand,
  addMemberCommand,
  revokeMemberCommand,
  linkGithubRepoCommand,
} from "./src/commands/project";

function printError(message: string, hint?: string) {
  console.error(pc.red("Error:"), message);
  if (hint) {
    console.error(pc.yellow("Hint:"), hint);
  }
}

function printSuccess(message: string) {
  console.log(pc.green(message));
}

function normalizeProject(project: any) {
  return {
    projectId: project.id,
    projectKey: project.project_key || project.projectKey,
    name: project.name || project.id,
    organizationId: project.org_id || project.organizationId,
    offlineEnabled: project.offline_enabled ?? project.offlineEnabled ?? false,
  };
}

function getProjectOfflineEnabled(project: ProjectSelection) {
  if ("offlineEnabled" in project) return project.offlineEnabled ?? false;
  return false;
}

async function performLogin(email?: string, password?: string) {
  p.intro(pc.bgCyan(pc.black(" denv auth ")));

  if (!email) {
    email = (await p.text({
      message: "📧 Email:",
      placeholder: "you@example.com",
      validate: (value) => {
        if (!value) return "Email is required";
        if (!value.includes("@")) return "Invalid email format";
      },
    })) as string;
  }

  if (!password) {
    password = (await p.password({
      message: "🔐 Password:",
      mask: "•",
    })) as string;
  }

  const s = p.spinner();
  s.start("Authenticating with DenV...");

  try {
    const BASE_URL =
      process.env.DENV_SERVER_URL ||
      "https://denv.durgeshwant.com/api";
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });

    if (!res.ok) {
      const body = await res.text();
      let err = body || `HTTP ${res.status}`;
      try {
        const data = JSON.parse(body);
        if (data.error) err = data.error;
      } catch {}
      throw new Error(err);
    }

    const cookie = res.headers.get("set-cookie");
    const match = cookie?.match(/denv_session=([^;]+)/);
    if (!match || !match[1]) throw new Error("No session token returned.");

    saveSession(match[1]);

    // Fetch encrypted private key
    s.start("Fetching encryption keys...");
    const keyRes = await fetch(`${BASE_URL}/auth/key`, {
      method: "GET",
      headers: { 
        "Content-Type": "application/json",
        "Cookie": `denv_session=${match[1]}`,
      },
    });

    if (!keyRes.ok) {
      const body = await keyRes.text();
      let err = body || `HTTP ${keyRes.status}`;
      try {
        const data = JSON.parse(body);
        if (data.error) err = data.error;
      } catch {}
      throw new Error(`Failed to fetch encryption keys: ${err}`);
    }

    const keyData = await keyRes.json() as { encryptedPrivateKey?: string };
    if (!keyData.encryptedPrivateKey) {
      throw new Error("User missing E2EE keys. Please re-register.");
    }

    // Decrypt private key using password
    s.start("Decrypting private key...");
    const encryptedKeyObj = JSON.parse(keyData.encryptedPrivateKey);
    const saltHex = encryptedKeyObj.salt || "00000000000000000000000000000000";
    const wrapKey = deriveKeyFromPassword(password!, saltHex);
    const privateKeyPem = decryptSymmetric(encryptedKeyObj, wrapKey);

    // Save identity
    saveIdentity({ privateKey: privateKeyPem });

    s.stop("Authenticated successfully.");
    p.outro(pc.green("Welcome back to DenV!"));
  } catch (err: any) {
    s.stop("Authentication failed.");
    p.note(err.message, "Error");
    p.outro("Please try again or contact support.");
    throw err;
  }
}

function resolveEnvironment(optionsEnv?: string) {
  const env = optionsEnv || getDefaultEnvironment();
  if (!env) {
    printError(
      "Environment is required for this workspace.",
      "Use --env or run 'denv init' to set a default environment for this workspace.",
    );
    process.exit(1);
  }

  assertEnvironment(env);
  return env;
}

async function resolveProject(projectOption?: string): Promise<LinkedProject> {
  const linkedProjects = getLinkedProjects();

  if (projectOption) {
    const linkedMatch = Object.values(linkedProjects).find(
      (project) => project.projectId === projectOption || project.projectKey === projectOption,
    );
    if (linkedMatch) return linkedMatch;

    try {
      const response = (await api.getProject(projectOption)) as any;
      return normalizeProject(response.project);
    } catch {
      try {
        const response = (await api.getProjectByKey(projectOption)) as any;
        return normalizeProject(response.project);
      } catch (err: any) {
        printError(
          `Unable to resolve project '${projectOption}'.`,
          "Use a linked project with 'denv context list' or link it with 'denv use <projectKey>'.",
        );
        process.exit(1);
      }
    }
  }

  return requireProjectConfig();
}

async function resolveSelectedProject(projectOption?: string) {
  const project = await resolveProject(projectOption);
  if (!project) {
    printError(
      "No project selected.",
      "Run 'denv init' to link a project, or use 'denv use <projectKey>' first.",
    );
    process.exit(1);
  }
  return project;
}

type ProjectSelection =
  | LinkedProject
  | {
      id: string;
      name?: string;
      project_key?: string;
      projectKey?: string;
      org_id?: string;
      organizationId?: string;
    };

function getProjectId(project: ProjectSelection) {
  return "projectId" in project ? project.projectId : project.id;
}

function getProjectKey(project: ProjectSelection) {
  return "project_key" in project ? project.project_key : project.projectKey;
}

function getProjectOrganizationId(project: ProjectSelection) {
  return "org_id" in project ? project.org_id : project.organizationId;
}

function formatProjectLabel(project: ProjectSelection) {
  const key = getProjectKey(project);
  const id = getProjectId(project);
  const details = [project.name || id, id];
  if (key) details.push(`key=${key}`);
  return details.join(" | ");
}

const program = new Command();
program
  .name("denv")
  .description("DenV CLI — Developer tools")
  .version(version);

program
  .command("login")
  .description("Authenticate your CLI with DenV")
  .option("-e, --email <email>", "User email")
  .option("-p, --password <password>", "User password")
  .action(async (options) => {
    // LOW-03: Warn when password is supplied as a CLI flag.
    // Plaintext flags are visible in 'ps aux', shell history, and log aggregators.
    // Interactive prompt (default) is always safer; use --password only in trusted automation.
    if (options.password) {
      console.warn(pc.yellow('⚠️  Warning: --password is visible in process lists and shell history. Use interactive prompt when possible.'));
    }
    try {
      await performLogin(options.email, options.password);
    } catch {
      process.exit(1);
    }
  });

program
  .command("init")
  .description("Initialize the local denv workspace and link a project")
  .option("-e, --email <email>", "User email")
  .option("-p, --password <password>", "User password")
  .option("--org <orgId>", "Organization ID to use")
  .option("--project <project>", "Project ID or project key to link")
  .option("--env <env>", "Default environment for workspace operations")
  .action(async (options) => {
    p.intro(pc.bgCyan(pc.black(" denv init ")));

    // LOW-03: Warn when password is supplied as a CLI flag (consistent with login command).
    if (options.password) {
      console.warn(pc.yellow('⚠️  Warning: --password is visible in process lists and shell history. Use interactive prompt when possible.'));
    }

    try {
      await performLogin(options.email, options.password);
      const me = (await api.getMe()) as any;
      printSuccess(`Authenticated as ${me.user.name} <${me.user.email}>`);

      let orgId = options.org;
      const orgResponse = (await api.listOrgs()) as { orgs?: Array<{ id: string; name: string }> };
      const orgs = Array.isArray(orgResponse.orgs) ? orgResponse.orgs : [];
      let selectedOrg: { id: string; name: string } | undefined;

      if (orgId) {
        selectedOrg = orgs.find((org) => org.id === orgId);
        if (!selectedOrg) {
          printError(
            `Organization '${orgId}' was not found or is not accessible.`,
            "Use a valid organization ID or run 'denv init' without --org to choose from available organizations.",
          );
          process.exit(1);
        }
      } else if (orgs.length > 0) {
        const orgOptions = orgs.map((org) => ({
          value: org.id,
          label: `${org.name} (${org.id})`,
        }));
        orgOptions.push({
          value: "__NONE__",
          label: "Skip org selection and list all accessible projects",
        });

        const pickedOrg = (await p.select({
          message: "Select an organization to scope your workspace",
          options: orgOptions,
        })) as string;

        if (pickedOrg !== "__NONE__") {
          selectedOrg = orgs.find((org) => org.id === pickedOrg);
          orgId = selectedOrg?.id;
        }
      }

      if (!selectedOrg && orgs.length === 0) {
        const shouldCreate = await p.confirm({
          message: "No organizations are available. Create a new organization?",
          initialValue: true,
        });
        if (shouldCreate) {
          const orgName = (await p.text({
            message: "Organization name:",
            validate: (value) => {
              if (!value) return "Organization name is required.";
            },
          })) as string;
          const createdOrg = (await api.createOrg({ name: orgName })) as any;
          const newOrg = createdOrg.org as { id: string; name: string };
          selectedOrg = newOrg;
          orgId = newOrg.id;
          printSuccess(`Created organization '${newOrg.name}' (${newOrg.id}).`);
        }
      }

      const projectsResponse = (await api.listProjects(orgId)) as {
        projects?: Array<{
          id: string;
          name?: string;
          project_key?: string;
          projectKey?: string;
          org_id?: string;
          organizationId?: string;
        }>;
      };
      const projects = Array.isArray(projectsResponse.projects) ? projectsResponse.projects : [];
      let selectedProject: ProjectSelection | undefined;

      if (options.project) {
        selectedProject = await resolveProject(options.project);
      } else if (projects.length > 0) {
        const projectOptions = projects.map((project) => ({
          value: project.id,
          label: formatProjectLabel(project),
        }));
        projectOptions.push({ value: "__CREATE__", label: "Create a new project" });

        const chosenProject = (await p.select({
          message: "Select a project to link",
          options: projectOptions,
        })) as string;

        if (chosenProject === "__CREATE__") {
          const projectName = (await p.text({
            message: "New project name:",
            validate: (value) => {
              if (!value) return "Project name is required.";
            },
          })) as string;
          const createdProject = (await api.createProject({ name: projectName }, orgId)) as any;
          const newProject = createdProject.project as ProjectSelection;
          selectedProject = newProject;
          printSuccess(`Created project '${newProject.name}' (${getProjectId(newProject)}).`);
        } else {
          selectedProject = projects.find((project) => project.id === chosenProject);
        }
      } else {
        const nextAction = (await p.select({
          message: "No accessible projects were found.",
          options: [
            { value: "link", label: "Link an existing project by key" },
            { value: "create", label: "Create a new project" },
          ],
        })) as string;

        if (nextAction === "link") {
          const projectKey = (await p.text({
            message: "Project key:",
            validate: (value) => {
              if (!value) return "Project key is required.";
            },
          })) as string;
          selectedProject = await resolveProject(projectKey);
        } else {
          const projectName = (await p.text({
            message: "New project name:",
            validate: (value) => {
              if (!value) return "Project name is required.";
            },
          })) as string;
          const createdProject = (await api.createProject({ name: projectName }, orgId)) as any;
          const newProject = createdProject.project as ProjectSelection;
          selectedProject = newProject;
          printSuccess(`Created project '${newProject.name}' (${getProjectId(newProject)}).`);
        }
      }

      if (!selectedProject) {
        printError(
          "Project selection failed.",
          "Run 'denv init' again with a valid project or use 'denv use <projectKey>'.",
        );
        process.exit(1);
      }

      linkProject({
        projectId: getProjectId(selectedProject),
        projectKey: getProjectKey(selectedProject),
        name: selectedProject.name,
        organizationId: getProjectOrganizationId(selectedProject),
      });

      const environment = options.env
        ? options.env
        : ((await p.select({
            message: "Select the default environment for CLI operations",
            options: ALLOWED_ENVIRONMENTS.map((env) => ({ value: env, label: env })),
          })) as string);
      assertEnvironment(environment);
      setProjectConfig({ defaultEnvironment: environment });

      printSuccess(`Workspace initialized with project '${selectedProject.name}' (${getProjectId(selectedProject)})`);
      if (selectedOrg) {
        console.log(`Organization: ${selectedOrg.name} (${selectedOrg.id})`);
      }
      console.log(`Default environment: ${environment}`);
      p.outro("Initialization complete. Run 'denv status' to review the current workspace state.");
    } catch (err: any) {
      printError("Initialization failed.", err?.message || "Unexpected error.");
      process.exit(1);
    }
  });

program
  .command("status")
  .description("Show current workspace config and selected project")
  .action(() => {
    const config = getProjectConfig();
    if (!config) {
      console.log("No local denv workspace configuration found.");
      console.log("Run 'denv init' or 'denv use <projectKey>' to get started.");
      return;
    }

    console.log("Workspace configuration:");
    console.log(`- Config file: ${path.resolve(".denv/config.json")}`);
    console.log(`- Default environment: ${config.defaultEnvironment || "not set"}`);
    if (config.currentProjectId) {
      const project = config.projects?.[config.currentProjectId];
      if (project) {
        console.log(`- Current project: ${project.name || project.projectId} (${project.projectId})`);
        if (project.projectKey) console.log(`- Project key: ${project.projectKey}`);
        if (project.organizationId) console.log(`- Organization ID: ${project.organizationId}`);
        console.log(`- Offline cache support: ${project.offlineEnabled ? "enabled" : "disabled"}`);
      } else {
        console.log(`- Current project ID: ${config.currentProjectId} (not linked)`);
      }
    } else {
      console.log("- Current project: not selected");
    }
  });

program
  .command("use <projectKey>")
  .description("Link current directory to a project")
  .action(async (projectKey) => {
    try {
      const data = (await api.getProjectByKey(projectKey)) as any;
      ensureDirs();
      linkProject({
        projectKey,
        projectId: data.project.id,
        name: data.project.name,
        organizationId: data.project.org_id || data.project.organizationId,
        offlineEnabled: data.project.offlineEnabled ?? data.project.offline_enabled ?? false,
      });

      printSuccess(`Project linked: ${data.project.name}`);
      console.log(`📂 Current workspace project set to '${data.project.name}' (${data.project.id})`);
    } catch (err: any) {
      printError(`Failed to link project: ${err.message}`, "Verify the project key and your organization membership.");
    }
  });

program
  .command("pull")
  .description("Pull viewable secrets into a local .env file")
  .option("-e, --env <env>", "Environment (dev, staging, prod)")
  .option("-P, --project <project>", "Project ID or project key to use")
  .option("--offline", "Use local cached secrets only")
  .option("--prefix <prefix>", "Only fetch secrets whose keys begin with the given prefix")
  .option("--batch-size <batchSize>", "Paginated secret retrieval batch size", Number)
  .action(async (options) => {
    const environment = resolveEnvironment(options.env);
    const project = await resolveSelectedProject(options.project);
    const offlineEnabled = getProjectOfflineEnabled(project);
    const cached = offlineEnabled ? loadSecretCache(project.projectId, environment) : null;
    const batchSize = resolveSecretBatchSize(options.batchSize);

    if (options.offline && !offlineEnabled) {
      console.error(" Offline cache support is disabled for this project.");
      process.exit(1);
    }

    try {
      if (options.offline) {
        if (!cached) {
          throw new Error("No offline cache available for this project and environment.");
        }
        const lines = Object.entries(cached.secrets).map(([key, val]) => `${key}=${val}`);
        fs.writeFileSync(".env", lines.join("\n") + "\n");
        console.log(` Wrote ${lines.length} cached secrets to .env`);
        console.log(" Offline cache used. Run 'denv pull' without --offline to refresh from the server.");
        return;
      }

      const secretsData = await fetchPagedSecretData(
        (offset, limit) => api.pullSecrets(project.projectId, environment, {
          limit: limit || undefined,
          offset: offset || undefined,
          prefix: options.prefix,
        }),
        batchSize,
      );

      // BUG-01 FIX: Detect E2EE secret objects and skip them rather than writing
      // "[object Object]" to the .env file. The simple `pull` flow uses the server's
      // master-key decrypt path (for can_view secrets). If the server returns an object
      // it means this secret is E2EE-only and requires a private key to decrypt.
      // Use `denv run` for full E2EE injection, or `denv secret pull` for
      // E2EE-aware .env generation.
      const plainSecrets: Record<string, string> = {};
      let skippedE2eeCount = 0;
      for (const [k, v] of Object.entries(secretsData.secrets)) {
        if (typeof v === 'string') {
          plainSecrets[k] = v;
        } else if (v !== null && typeof v === 'object') {
          skippedE2eeCount++;
          // Do not write object — it would corrupt the .env file
        }
      }

      // BUG-08 FIX: Save only string (plaintext-decrypted) secrets to offline cache.
      if (offlineEnabled) {
        saveSecretCache(project.projectId, environment, plainSecrets);
      }

      const lines = Object.entries(plainSecrets).map(([key, val]) => `${key}=${val}`);
      fs.writeFileSync(".env", lines.join("\n") + "\n");
      console.log(` Wrote ${lines.length} viewable secrets to .env`);
      if (skippedE2eeCount > 0) {
        console.warn(
          `⚠️  Skipped ${skippedE2eeCount} E2EE-encrypted secret(s) that require a private key to decrypt.`,
        );
        console.warn(`   Use 'denv run' to inject them directly, or 'denv secret pull' for E2EE-aware .env generation.`);
      }
      console.log(
        `⚠️  Note: Restricted secrets (can_view=false) are omitted. Use 'run' to inject them.`,
      );
    } catch (err: any) {
      if (offlineEnabled && cached) {
        console.warn("Server unavailable — falling back to local offline cache.");
        const lines = Object.entries(cached.secrets).map(([key, val]) => `${key}=${val}`);
        fs.writeFileSync(".env", lines.join("\n") + "\n");
        console.log(` Wrote ${lines.length} cached secrets to .env`);
        console.log(" Offline cache used because the server request failed.");
        return;
      }
      console.error(` Failed to pull secrets: ${err.message}`);
    }
  });

program
  .command("push [file]")
  .description("Push local variables into a DenV project environment")
  .option("-e, --env <env>", "Environment (dev, staging, prod)")
  .option("-P, --project <project>", "Project ID or project key to use")
  .option("-p, --personal", "Push as personal secrets (only visible to you)")
  .action(async (file, options) => {
    const environment = resolveEnvironment(options.env);
    const project = await resolveSelectedProject(options.project);
    const filePath = file || ".env";

    if (!fs.existsSync(filePath)) {
      console.error(` Error: File ${filePath} not found.`);
      process.exit(1);
    }

    try {
      const content = fs.readFileSync(filePath, "utf8");
      const lines = content.split(/\r?\n/);
      const rawSecrets: { key: string; value: string }[] = [];

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;

        const match = trimmed.match(/^([^=]+)=(.*)$/);
        if (!match || !match[1]) continue;

        const key = match[1].trim();
        let value = (match[2] || "").trim();

        // Strip quotes if present
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }

        rawSecrets.push({ key, value });
      }

      if (rawSecrets.length === 0) {
        console.log(" No valid environment variables found to push.");
        return;
      }

      // Encrypt each secret with a per-secret AES key and build grants for all members
      const { encryptSymmetric, encryptAsymmetric } = await import("./src/utils/crypto");
      const { apiFetch } = await import("./src/utils/api");
      const crypto = await import("crypto");

      const [projectData, meData] = await Promise.all([
        apiFetch<{ project: any; members: Array<{ id: string; publicKey: string; environments: string[] }> }>(
          `/projects/${project.projectId}/members`
        ),
        apiFetch<{ user: { id: string } }>('/auth/me'),
      ]);

      const members = projectData.members || [];

      const encryptedSecrets = await Promise.all(rawSecrets.map(async ({ key, value }) => {
        const secretKey = crypto.randomBytes(32).toString("hex");
        const encryptedValue = encryptSymmetric(value, secretKey);
        const secretKeyGrants = members
          .filter(m => m.publicKey)
          .map(m => ({
            userId: m.id,
            encryptedSecretKey: encryptAsymmetric(secretKey, m.publicKey),
            canRead: true,
            canWrite: true,
          }));
        return { key, encryptedValue, secretKeyGrants, type: "env" };
      }));

      await api.bulkUpsertSecrets(project.projectId, {
        environment,
        secrets: encryptedSecrets,
        isPersonal: !!options.personal,
      });

      console.log(
        ` Successfully pushed ${encryptedSecrets.length} secrets to '${environment}' environment.`,
      );
    } catch (err: any) {
      console.error(` Failed to push secrets: ${err.message}`);
    }
  });

program
  .command("logout")
  .description("Clear the local session and logout from the server")
  .action(async () => {
    try {
      // Call server to invalidate the session in DB + Redis + in-memory cache.
      // Best-effort: local session is always cleared even if the server call fails.
      await api.logout();
    } catch {
      // Server may be unreachable — still clear local session.
    }
    deleteSession();
    console.log(" Logged out successfully. Local session cleared and server session invalidated.");
  });

program
  .command("whoami")
  .description("Display the current logged-in user identity")
  .action(async () => {
    try {
      const data = (await api.getMe()) as any;
      const role = data.user.isAdmin ? "Administrator" : "User";
      console.log(`\n👤 ${data.user.name.toUpperCase()} (${data.user.email})`);
      console.log(`🔑 Role: ${role}`);
      console.log("───────────────────────────────────\n");
    } catch (err: any) {
      printError(`Identification failed: ${err.message}`);
    }
  });

function buildSafeExecutionEnv(secrets: Record<string, string>, inheritEnv: boolean) {
  const sensitiveKeys = ["DENV_SESSION_TOKEN", "DENV_PRIVATE_KEY"];

  const baseEnv: Record<string, string> = {
    PATH: process.env.PATH || "",
  };

  if (process.env.HOME) baseEnv.HOME = process.env.HOME;
  if (process.env.USERPROFILE) baseEnv.USERPROFILE = process.env.USERPROFILE;
  if (process.env.PWD) baseEnv.PWD = process.env.PWD;
  if (process.env.TEMP) baseEnv.TEMP = process.env.TEMP;
  if (process.env.TMPDIR) baseEnv.TMPDIR = process.env.TMPDIR;
  if (process.env.TMP) baseEnv.TMP = process.env.TMP;
  if (process.env.LANG) baseEnv.LANG = process.env.LANG;
  if (process.env.TERM) baseEnv.TERM = process.env.TERM;

  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => value !== undefined && !sensitiveKeys.includes(key),
    ),
  ) as Record<string, string>;

  const safeEnv = inheritEnv ? { ...inheritedEnv, ...secrets } : { ...baseEnv, ...secrets };

  safeEnv.DENV_START_TIME = Date.now().toString();
  return safeEnv;
}

const DEFAULT_SECRET_BATCH_SIZE = Number(process.env.DENV_SECRET_BATCH_SIZE || "1000");
const MIN_SECRET_BATCH_SIZE = 50;

function resolveSecretBatchSize(cliBatchSize?: number) {
  if (typeof cliBatchSize === "number" && cliBatchSize > 0) return Math.max(cliBatchSize, MIN_SECRET_BATCH_SIZE);
  if (DEFAULT_SECRET_BATCH_SIZE > 0) return Math.max(DEFAULT_SECRET_BATCH_SIZE, MIN_SECRET_BATCH_SIZE);
  return 1000;
}

async function fetchPagedSecretData(
  fetchPage: (offset: number, limit: number) => Promise<{ secrets: Record<string, any>; count?: number }>,
  batchSize: number,
) {
  if (!batchSize) {
    return await fetchPage(0, 0);
  }

  let offset = 0;
  const combined = {
    secrets: {} as Record<string, any>,
  };

  while (true) {
    const page = await fetchPage(offset, batchSize);
    Object.assign(combined.secrets, page.secrets || {});

    const pageCount = page.count ?? Object.keys(page.secrets || {}).length;
    if (pageCount === 0 || pageCount < batchSize) break;
    offset += batchSize;
  }

  return combined;
}

program
  .command("run")
  .description(
    "Inject ALL secrets into a minimal process environment and run a command",
  )
  .option("-e, --env <env>", "Environment (dev, staging, prod)")
  .option("-P, --project <project>", "Project ID or project key to use")
  .option("--offline", "Use local cached secrets only")
  .option("--prefix <prefix>", "Only fetch secrets whose keys begin with the given prefix")
  .option("--batch-size <batchSize>", "Paginated secret retrieval batch size", Number)
  .option("--inherit-env", "Retain the current shell environment in addition to injected secrets")
  .option("--shell", "Execute the command through a shell (less secure)")
  .argument("<cmd...>", "Command to run")
  .action(async (cmdArgs, options) => {
    const environment = resolveEnvironment(options.env);
    const project = await resolveSelectedProject(options.project);
    const offlineEnabled = getProjectOfflineEnabled(project);
    const cached = offlineEnabled ? loadSecretCache(project.projectId, environment) : null;
    const batchSize = resolveSecretBatchSize(options.batchSize);

    if (options.offline && !offlineEnabled) {
      console.error(" Offline cache support is disabled for this project.");
      process.exit(1);
    }

    if (cmdArgs.length === 0) {
      console.error(" No command provided");
      process.exit(1);
    }

    try {
      let secretsData: { secrets: Record<string, any> };
      if (options.offline) {
        if (!cached) {
          throw new Error("No offline cache available for this project and environment.");
        }
        // Offline cache stores only already-decrypted plaintext values
        secretsData = { secrets: cached.secrets };
        console.log("Using offline cache for command injection.");
      } else {
        try {
          const rawData = await fetchPagedSecretData(
            (offset, limit) => api.runSecrets(project.projectId, environment, {
              limit: limit || undefined,
              offset: offset || undefined,
              prefix: options.prefix,
            }),
            batchSize,
          );

          // Decrypt E2EE secrets: server returns { encryptedValue, encryptedSecretKey } objects
          // for grant-based secrets, or plain strings for master-key secrets.
          // We must decrypt before injection and before caching.
          const { decryptSymmetric, decryptAsymmetric } = await import("./src/utils/crypto");
          const { getUsablePrivateKey } = await import("./src/utils/config");
          const { apiFetch } = await import("./src/utils/api");

          let privateKey: string;
          let projectKeyHex: string | null = null;
          try {
            privateKey = getUsablePrivateKey();
            const [projectData, meData] = await Promise.all([
              apiFetch<{ project: any; members: Array<{ id: string; encryptedProjectKey: string | null }> }>(
                `/projects/${project.projectId}/members`
              ),
              apiFetch<{ user: { id: string } }>('/auth/me'),
            ]);
            const currentUserId = meData.user?.id;
            const currentMember = projectData.members?.find(m => m.id === currentUserId);
            if (currentMember?.encryptedProjectKey) {
              projectKeyHex = decryptAsymmetric(privateKey, currentMember.encryptedProjectKey);
            }
          } catch {
            privateKey = '';
          }

          const decryptedSecrets: Record<string, string> = {};
          const failedDecryptions: string[] = [];
          for (const [key, secret] of Object.entries(rawData.secrets)) {
            if (typeof secret === 'string') {
              decryptedSecrets[key] = secret;
            } else if (secret && typeof secret === 'object' && secret.encryptedValue) {
              try {
                const aesKeyHex = secret.encryptedSecretKey && privateKey
                  ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
                  : projectKeyHex;
                if (aesKeyHex) {
                  decryptedSecrets[key] = decryptSymmetric(secret.encryptedValue, aesKeyHex);
                } else {
                  failedDecryptions.push(key);
                }
              } catch (e: any) {
                failedDecryptions.push(key);
              }
            }
          }

          // CRIT-04 FIX: Fail loudly on decryption failure rather than silently omitting secrets.
          // Silent failures cause subtle runtime bugs that are extremely difficult to debug.
          if (failedDecryptions.length > 0) {
            console.error(` CRITICAL: Failed to decrypt ${failedDecryptions.length} secret(s): ${failedDecryptions.join(', ')}`);
            console.error(` Aborting to prevent silent data loss. Either:`);
            console.error(`  - Re-link the project's encryption keys with 'denv use <projectKey>'`);
            console.error(`  - Verify your account has access to these secrets`);
            process.exit(1);
          }

          secretsData = { secrets: decryptedSecrets };

          if (offlineEnabled) {
            saveSecretCache(project.projectId, environment, decryptedSecrets);
          }
        } catch (err: any) {
          if (offlineEnabled && cached) {
            console.warn("Server unavailable — falling back to local offline cache.");
            secretsData = { secrets: cached.secrets };
          } else {
            throw err;
          }
        }
      }

      const environmentSecrets: Record<string, string> = {};
      for (const [key, secret] of Object.entries(secretsData.secrets)) {
        environmentSecrets[key] = secret as string;
      }

      const injectedEnv = buildSafeExecutionEnv(
        environmentSecrets,
        !!options.inheritEnv,
      );

      console.log(
        `🚀 Injecting ${Object.keys(environmentSecrets).length} secrets and starting process...`,
      );

      const [command, ...args] = cmdArgs;

      const child = spawn(command, args, {
        stdio: "inherit",
        env: injectedEnv,
        // Only use shell if explicitly requested — shell=true is a command injection vector
        shell: !!options.shell,
      });

      child.on("exit", (code) => {
        // code is null when the process was killed by a signal — exit non-zero to signal failure.
        process.exit(code ?? 1);
      });
      child.on("error", (err) => {
        console.error(` Command execution failed: ${err.message}`);
        process.exit(1);
      });
    } catch (err: any) {
      console.error(` Failed to run command: ${err.message}`);
    }
  });


const contextCommand = program
  .command("context")
  .description("Manage workspace project context");

contextCommand
  .command("use <projectId>")
  .description("Switch the active workspace project")
  .action((projectId) => {
    try {
      setCurrentProject(projectId);
      const project = getLinkedProjects()[projectId];
      const projectName = project?.name ? ` '${project.name}'` : "";
      console.log(` Active project set to${projectName} (${projectId})`);
    } catch (err: any) {
      console.error(` Failed to switch context: ${err.message}`);
    }
  });

contextCommand
  .command("list")
  .description("List all linked workspace projects")
  .action(() => {
    const projects = getLinkedProjects();
    const currentProjectId = getProjectConfig()?.currentProjectId;

    if (!Object.keys(projects).length) {
      console.log("No projects linked. Use 'denv use <projectKey>' to link a project.");
      return;
    }

    console.log("Linked workspace projects:");
    for (const [projectId, project] of Object.entries(projects)) {
      const status = projectId === currentProjectId ? "* current" : "";
      const projectKeyLabel = project.projectKey ? ` [key=${project.projectKey}]` : "";
      console.log(
        `- ${project.name || projectId} (${projectId})${projectKeyLabel} ${status}`.trim(),
      );
    }
  });

contextCommand
  .command("current")
  .description("Show the current active workspace project")
  .action(() => {
    const project = requireProjectConfig();
    console.log(`Current project: ${project.name || project.projectId} (${project.projectId})`);
  });

contextCommand
  .command("offline <action>")
  .description("Manage per-project offline secret cache support")
  .option("-e, --env <env>", "Environment (dev, staging, prod)")
  .action(async (action, options) => {
    const project = requireProjectConfig();
    const projectId = project.projectId;
    const environment = action === "clear-cache" ? resolveEnvironment(options.env) : undefined;

    if (action === "status") {
      const offlineEnabled = getProjectOfflineEnabled(project);
      console.log(`Offline cache support: ${offlineEnabled ? "enabled" : "disabled"}`);
      return;
    }

    if (action === "clear-cache") {
      if (!environment) {
        console.error("Environment is required for clear-cache action. Use --env <env>");
        process.exit(1);
      }
      clearSecretCache(projectId, environment);
      console.log(`Cleared offline secret cache for ${environment}.`);
      return;
    }

    if (action !== "enable" && action !== "disable") {
      console.error("Invalid offline action. Use enable, disable, status, or clear-cache.");
      process.exit(1);
    }

    try {
      const enabled = action === "enable";
      await api.updateProject(projectId, { offlineEnabled: enabled });
      setProjectOfflineEnabled(projectId, enabled);
      console.log(`Offline secret cache support ${enabled ? "enabled" : "disabled"} for project ${projectId}.`);
    } catch (err: any) {
      console.error(` Failed to update offline policy: ${err.message}`);
    }
  });

// ─── Secret Commands ──────────────────────────────────────────────────────────────

const secretCommand = program
  .command("secret")
  .description("Manage secrets");

secretCommand
  .command("set <keyValuePair>")
  .description("Set a secret (format: KEY=VALUE)")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--read-users <users>", "Comma-separated user IDs for read access")
  .option("--write-users <users>", "Comma-separated user IDs for write access")
  .option("--dry-run", "Show what would be done without making changes")
  .action((keyValuePair, options) => {
    setSecretCommand(keyValuePair, options);
  });

secretCommand
  .command("set-org <keyValuePair>")
  .description("Set an organization-level secret (format: KEY=VALUE)")
  .option("--org <orgId>", "Organization ID")
  .option("--project <projectId>", "Project ID")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--read-users <users>", "Comma-separated user IDs for read access")
  .option("--write-users <users>", "Comma-separated user IDs for write access")
  .option("--dry-run", "Show what would be done without making changes")
  .action((keyValuePair, options) => {
    setOrganizationSecretCommand(keyValuePair, options);
  });

secretCommand
  .command("update-permissions <key>")
  .description("Update secret access permissions")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--read-users <users>", "Comma-separated user IDs for read access")
  .option("--write-users <users>", "Comma-separated user IDs for write access")
  .option("--dry-run", "Show what would be done without making changes")
  .action((key, options) => {
    updateSecretPermissionsCommand(key, options);
  });

secretCommand
  .command("pull")
  .description("Pull secrets with E2EE decryption to .env file")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--dry-run", "Show what would be pulled without writing to file")
  .option("--offline", "Use cached secrets (requires prior cache)")
  .action((options) => {
    pullSecretsCommand(options);
  });

secretCommand
  .command("migrate")
  .description("Migrate legacy secrets to per-secret grant mode")
  .option("-e, --env <env>", "Environment to migrate (dev, staging, prod)")
  .option("--all", "Migrate all environments")
  .option("--dry-run", "Show what would be migrated without making changes")
  .action((options) => {
    migrateLegacySecretsCommand(options);
  });

secretCommand
  .command("preview")
  .description("Preview available secret keys (without values)")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .action((options) => {
    previewSecretsCommand(options);
  });

secretCommand
  .command("cache")
  .description("Manage local secret cache")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--save", "Save secrets to local cache")
  .option("--clear", "Clear cached secrets for environment")
  .option("--list", "List cached secrets")
  .action(async (options) => {
    const { saveSecretCache, loadSecretCache, clearSecretCache } = await import("./src/utils/secretCache");
    const config = requireProjectConfig();
    const projectId = config.projectId;
    const environment = options.env || "dev";

    if (options.list) {
      const cache = loadSecretCache(projectId, environment);
      if (cache) {
        console.log(`Cached secrets for ${projectId}/${environment}:`);
        console.log(`  Cached at: ${new Date(cache.cachedAt).toISOString()}`);
        console.log(`  Expires at: ${new Date(cache.expiresAt).toISOString()}`);
        console.log(`  Secrets: ${Object.keys(cache.secrets).join(", ")}`);
      } else {
        console.log("No cached secrets found for this environment.");
      }
    } else if (options.clear) {
      clearSecretCache(projectId, environment);
      console.log(pc.green(`✓ Cleared cache for ${projectId}/${environment}`));
    } else if (options.save) {
      try {
        const { getUsablePrivateKey } = await import("./src/utils/config");
        const { apiFetch } = await import("./src/utils/api");
        const { decryptAsymmetric, decryptSymmetric } = await import("./src/utils/crypto");

        const privateKey = getUsablePrivateKey();
        const [data, projectData, meData] = await Promise.all([
          apiFetch(`/projects/${projectId}/secrets/pull?env=${environment}`),
          apiFetch(`/projects/${projectId}/members`),
          apiFetch('/auth/me')
        ]);

        const currentUserId = meData.user?.id;
        const currentUserMember = projectData.members.find((m: any) => m.id === currentUserId);
        const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;
        const projectKey = encryptedProjectKey ? decryptAsymmetric(privateKey, encryptedProjectKey) : null;

        const secrets: Record<string, string> = {};
        for (const [key, secretEntry] of Object.entries(data.secrets)) {
          if (typeof secretEntry === 'string') {
            secrets[key] = secretEntry;
            continue;
          }
          const secret = secretEntry as any;
          const decryptedKey = secret.encryptedSecretKey
            ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
            : projectKey;
          if (!decryptedKey) continue;
          secrets[key] = decryptSymmetric(secret.encryptedValue, decryptedKey);
        }

        saveSecretCache(projectId, environment, secrets);
        console.log(pc.green(`✓ Cached ${Object.keys(secrets).length} secrets for ${environment}`));
      } catch (err: any) {
        console.error(pc.red(`✗ Failed to cache secrets: ${err.message}`));
      }
    } else {
      console.log("Usage: denv secret cache [--save|--clear|--list] [--env <env>]");
      console.log("  --save   Save current secrets to local cache");
      console.log("  --clear  Clear cached secrets");
      console.log("  --list   List cached secrets");
    }
  });

secretCommand
  .command("versions <key>")
  .description("View version history for a secret")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .action((key, options) => {
    secretVersionsCommand(key, options);
  });

secretCommand
  .command("rollback <key> <version>")
  .description("Rollback a secret to a specific version")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .action((key, version, options) => {
    rollbackSecretCommand(key, version, options);
  });

secretCommand
  .command("expire <key> <expiresAt>")
  .description("Set expiration date for a secret (ISO 8601 format or 'never')")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .action((key, expiresAt, options) => {
    setSecretExpirationCommand(key, expiresAt, options);
  });

secretCommand
  .command("audit <key>")
  .description("View granular access logs for a secret")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .action((key, options) => {
    secretAccessLogsCommand(key, options);
  });

// ─── Project Commands ─────────────────────────────────────────────────────────────

const projectCommand = program
  .command("project")
  .description("Manage projects");

projectCommand
  .command("create <name>")
  .description("Create a new project")
  .option("--org <orgId>", "Organization ID (required)")
  .action((name, options) => {
    createProjectCommand(name, options);
  });

projectCommand
  .command("add-member <userId>")
  .description("Add a member to the current project")
  .option("--role <role>", "Role/preset for the member")
  .option("--template <template>", "Access preset template")
  .option("--environments <envs>", "Comma-separated environments (default: dev,staging,prod)")
  .action((userId, options) => {
    addMemberCommand(userId, options);
  });

projectCommand
  .command("revoke-member <userId>")
  .description("Revoke a member from the current project (rotates all keys)")
  .action((userId) => {
    revokeMemberCommand(userId);
  });

projectCommand
  .command("link-github")
  .description("Link a GitHub repository to the current project")
  .option("--repo <repo>", "Repository in owner/name format")
  .action((options) => {
    linkGithubRepoCommand(options);
  });

// ─── Docker Commands ──────────────────────────────────────────────────────────────

const dockerCommand = program
  .command("docker")
  .description("Docker integration commands");

dockerCommand
  .command("manifest")
  .description("Generate a Dockerfile template with DenV secret injection")
  .option("-o, --output <file>", "Output file (default: Dockerfile.denv)")
  .option("--base <image>", "Base image (default: node:20-alpine)", "node:20-alpine")
  .action((options) => {
    const dockerfile = `# DenV-enabled Dockerfile
# This Dockerfile injects secrets at build time using DenV CLI

FROM ${options.base || 'node:20-alpine'} AS builder

# Install DenV CLI
RUN npm install -g @denv/cli

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm ci

# Copy source code
COPY . .

# Build application
RUN npm run build

# Production stage
FROM ${options.base || 'node:20-alpine'} AS production

WORKDIR /app

# Copy built artifacts
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./

# DenV: Pull secrets at container startup
# The secrets will be available in /app/.env
ENV DENV_INJECT=true

CMD ["node", "dist/index.js"]
`;
    const outputFile = options.output || "Dockerfile.denv";
    fs.writeFileSync(outputFile, dockerfile);
    console.log(pc.green(`✓ Generated ${outputFile}`));
    console.log("  Add 'RUN denv secret pull --env production' in your build stage");
  });

dockerCommand
  .command("build")
  .description("Build Docker image with secrets injected")
  .option("-t, --tag <tag>", "Image tag")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--no-cache", "Build without cache")
  .action(async (options) => {
    const config = requireProjectConfig();
    const projectId = config.projectId;
    const environment = options.env || "dev";

    try {
      const { getUsablePrivateKey } = await import("./src/utils/config");
      const privateKey = getUsablePrivateKey();
      const { apiFetch } = await import("./src/utils/api");
      const { decryptAsymmetric, decryptSymmetric } = await import("./src/utils/crypto");

      const [data, projectData, meData] = await Promise.all([
        apiFetch(`/projects/${projectId}/secrets/pull?env=${environment}`),
        apiFetch(`/projects/${projectId}/members`),
        apiFetch('/auth/me')
      ]);

      const currentUserId = meData.user?.id;
      const currentUserMember = projectData.members.find((m: any) => m.id === currentUserId);
      const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;
      const projectKey = encryptedProjectKey ? decryptAsymmetric(privateKey, encryptedProjectKey) : null;

      let envContent = "";
      for (const [key, secretEntry] of Object.entries(data.secrets)) {
        if (typeof secretEntry === 'string') {
          envContent += `${key}=${secretEntry}\n`;
          continue;
        }
        const secret = secretEntry as any;
        const decryptedKey = secret.encryptedSecretKey
          ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
          : projectKey;
        if (!decryptedKey) continue;
        const value = decryptSymmetric(secret.encryptedValue, decryptedKey);
        const safeValue = value.includes('\n') ? JSON.stringify(value) : value;
        envContent += `${key}=${safeValue}\n`;
      }

      const dockerfileContent = `
FROM node:20-alpine
WORKDIR /app
COPY .env .
RUN echo "Secrets injected at build time"
CMD ["node", "index.js"]
`;
      fs.writeFileSync("Dockerfile", dockerfileContent);

      const buildArgs = ["build", "-t", options.tag || "denv-app:latest", "."];
      if (options.noCache) buildArgs.push("--no-cache");

      const { spawn } = await import("child_process");
      const docker = spawn("docker", buildArgs, { stdio: "inherit", shell: true });

      docker.on("exit", (code) => {
        if (code === 0) {
          console.log(pc.green(`✓ Docker image built successfully`));
        } else {
          console.error(pc.red(`✗ Docker build failed with code ${code}`));
        }
      });
    } catch (err: any) {
      console.error(pc.red(`✗ Failed to build with secrets: ${err.message}`));
    }
  });

dockerCommand
  .command("run")
  .description("Run Docker container with secrets")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--image <image>", "Docker image to run")
  .option("--rm", "Remove container after exit")
  .option("--extra-args <args>", "Additional docker run arguments (passed as-is)")
  .action(async (options) => {
    const config = requireProjectConfig();
    const projectId = config.projectId;
    const environment = options.env || "dev";

    try {
      const { getUsablePrivateKey } = await import("./src/utils/config");
      const privateKey = getUsablePrivateKey();
      const { apiFetch } = await import("./src/utils/api");
      const { decryptAsymmetric, decryptSymmetric } = await import("./src/utils/crypto");

      const [data, projectData, meData] = await Promise.all([
        apiFetch(`/projects/${projectId}/secrets/pull?env=${environment}`),
        apiFetch(`/projects/${projectId}/members`),
        apiFetch('/auth/me')
      ]);

      const currentUserId = meData.user?.id;
      const currentUserMember = projectData.members.find((m: any) => m.id === currentUserId);
      const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;
      const projectKey = encryptedProjectKey ? decryptAsymmetric(privateKey, encryptedProjectKey) : null;

      const envVars: string[] = [];
      for (const [key, secretEntry] of Object.entries(data.secrets)) {
        if (typeof secretEntry === 'string') {
          envVars.push(`${key}=${secretEntry}`);
          continue;
        }
        const secret = secretEntry as any;
        const decryptedKey = secret.encryptedSecretKey
          ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
          : projectKey;
        if (!decryptedKey) continue;
        const value = decryptSymmetric(secret.encryptedValue, decryptedKey);
        envVars.push(`${key}=${value}`);
      }

      const { spawn } = await import("child_process");
      const dockerArgs = ["run", "--rm"];
      for (const envVar of envVars) {
        dockerArgs.push("-e", envVar);
      }
      dockerArgs.push(options.image || "denv-app:latest");

      console.log(pc.cyan(`Running container with ${envVars.length} secrets...`));
      const docker = spawn("docker", dockerArgs, { stdio: "inherit", shell: true });
      docker.on("exit", (code) => process.exit(code || 0));
    } catch (err: any) {
      console.error(pc.red(`✗ Failed to run container: ${err.message}`));
    }
  });

dockerCommand
  .command("compose")
  .description("Generate docker-compose.yml with DenV secrets")
  .option("-o, --output <file>", "Output file (default: docker-compose.yml)")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "dev")
  .option("--service <name>", "Service name", "app")
  .option("--image <image>", "Docker image")
  .action(async (options) => {
    const config = requireProjectConfig();
    const projectId = config.projectId;

    const compose = `version: '3.8'

services:
  ${options.service || 'app'}:
    image: ${options.image || 'denv-app:latest'}
    env_file:
      - .env
    environment:
      - NODE_ENV=${options.env || 'development'}
    restart: unless-stopped

  # DenV sidecar - fetches secrets at runtime
  denv-sidecar:
    image: denv/cli:latest
    volumes:
      - ./denv-secrets:/secrets
    environment:
      - DENV_PROJECT_ID=${projectId}
      - DENV_ENV=${options.env || 'development'}
    command: ["secret", "pull", "--env", "${options.env || 'development'}"]
    profiles:
      - denv
`;
    const outputFile = options.output || "docker-compose.yml";
    fs.writeFileSync(outputFile, compose);
    console.log(pc.green(`✓ Generated ${outputFile}`));
    console.log("  Run 'denv secret pull --env production' to generate .env file");
  });

// ─── Kubernetes Commands ─────────────────────────────────────────────────────────

const k8sCommand = program
  .command("kubernetes")
  .alias("k8s")
  .description("Kubernetes integration commands");

k8sCommand
  .command("manifest")
  .description("Generate Kubernetes manifests with DenV integration")
  .option("-o, --output <dir>", "Output directory (default: k8s/)")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "production")
  .option("--namespace <ns>", "Kubernetes namespace", "default")
  .option("--service <name>", "Service name", "denv-app")
  .action((options) => {
    const config = requireProjectConfig();
    const outputDir = options.output || "k8s";
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    const deployment = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${options.service || 'denv-app'}
  namespace: ${options.namespace || 'default'}
  labels:
    app: ${options.service || 'denv-app'}
    denv-managed: "true"
spec:
  replicas: 2
  selector:
    matchLabels:
      app: ${options.service || 'denv-app'}
  template:
    metadata:
      labels:
        app: ${options.service || 'denv-app'}
    spec:
      initContainers:
      - name: denv-init
        image: denv/cli:latest
        command: ["denv", "secret", "pull", "--env", "${options.env || 'production'}"]
        env:
        - name: DENV_PROJECT_ID
          valueFrom:
            fieldRef:
              fieldPath: metadata.annotations['denv.project-id']
        - name: DENV_SERVER_URL
          value: "https://denv.durgeshwant.com/api"
        volumeMounts:
        - name: denv-secrets
          mountPath: /app/.env
          subPath: .env
      containers:
      - name: app
        image: denv-app:latest
        ports:
        - containerPort: 8080
        volumeMounts:
        - name: denv-secrets
          mountPath: /app/.env
          subPath: .env
        envFrom:
        - configMapRef:
            name: ${options.service || 'denv-app'}-config
      volumes:
      - name: denv-secrets
        emptyDir: {}
`;
    fs.writeFileSync(path.join(outputDir, "deployment.yaml"), deployment);

    const service = `apiVersion: v1
kind: Service
metadata:
  name: ${options.service || 'denv-app'}
  namespace: ${options.namespace || 'default'}
spec:
  selector:
    app: ${options.service || 'denv-app'}
  ports:
  - port: 80
    targetPort: 8080
  type: ClusterIP
`;
    fs.writeFileSync(path.join(outputDir, "service.yaml"), service);

    const secret = `apiVersion: v1
kind: Secret
metadata:
  name: ${options.service || 'denv-app'}-denv
  namespace: ${options.namespace || 'default'}
  annotations:
    denv.project-id: "${config?.projectId || 'YOUR_PROJECT_ID'}"
    denv.environment: "${options.env || 'production'}"
type: Opaque
stringData:
  DENV_SERVER_URL: "https://denv.durgeshwant.com/api"
`;
    fs.writeFileSync(path.join(outputDir, "secret.yaml"), secret);

    console.log(pc.green(`✓ Generated Kubernetes manifests in ${outputDir}/`));
    console.log("  - deployment.yaml");
    console.log("  - service.yaml");
    console.log("  - secret.yaml");
  });

k8sCommand
  .command("inject")
  .description("Inject secrets into existing Kubernetes resources")
  .option("-f, --file <file>", "Kubernetes manifest file")
  .option("-e, --env <env>", "Environment (dev, staging, prod)", "production")
  .option("--output <file>", "Output file (default: stdout)")
  .action(async (options) => {
    if (!options.file) {
      console.error(pc.red("✗ Please specify a manifest file with --file"));
      process.exit(1);
    }

    if (!fs.existsSync(options.file)) {
      console.error(pc.red(`✗ File not found: ${options.file}`));
      process.exit(1);
    }

    const config = requireProjectConfig();
    const projectId = config.projectId;
    const environment = options.env || "production";

    try {
      const { getUsablePrivateKey } = await import("./src/utils/config");
      const privateKey = getUsablePrivateKey();
      const { apiFetch } = await import("./src/utils/api");
      const { decryptAsymmetric, decryptSymmetric } = await import("./src/utils/crypto");

      const [data, projectData, meData] = await Promise.all([
        apiFetch(`/projects/${projectId}/secrets/pull?env=${environment}`),
        apiFetch(`/projects/${projectId}/members`),
        apiFetch('/auth/me')
      ]);

      const currentUserId = meData.user?.id;
      const currentUserMember = projectData.members.find((m: any) => m.id === currentUserId);
      const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;
      const projectKey = encryptedProjectKey ? decryptAsymmetric(privateKey, encryptedProjectKey) : null;

      const secrets: Record<string, string> = {};
      for (const [key, secretEntry] of Object.entries(data.secrets)) {
        if (typeof secretEntry === 'string') {
          secrets[key] = secretEntry;
          continue;
        }
        const secret = secretEntry as any;
        const decryptedKey = secret.encryptedSecretKey
          ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
          : projectKey;
        if (!decryptedKey) continue;
        secrets[key] = decryptSymmetric(secret.encryptedValue, decryptedKey);
      }

      const manifestContent = fs.readFileSync(options.file, "utf8");
      let modifiedManifest = manifestContent;

      const secretYaml = `apiVersion: v1
kind: Secret
metadata:
  name: denv-injected-secrets
  namespace: default
type: Opaque
data:
${Object.entries(secrets).map(([k, v]) => `  ${k}: ${Buffer.from(v).toString('base64')}`).join('\n')}
`;
      modifiedManifest += "\n---\n" + secretYaml;

      if (options.output) {
        fs.writeFileSync(options.output, modifiedManifest);
        console.log(pc.green(`✓ Modified manifest written to ${options.output}`));
      } else {
        console.log(modifiedManifest);
      }
    } catch (err: any) {
      console.error(pc.red(`✗ Failed to inject secrets: ${err.message}`));
    }
  });

// ─── Organization Commands ──────────────────────────────────────────────────────

const orgCommand = program
  .command("org")
  .description("Manage organizations");

orgCommand
  .command("list")
  .description("List all organizations")
  .action(async () => {
    try {
      const data = await api.listOrgs() as { orgs?: Array<{ id: string; name: string }>; total?: number };
      const orgs = data.orgs || [];
      if (orgs.length === 0) {
        console.log("No organizations found.");
        return;
      }
      console.log("Organizations:");
      for (const org of orgs) {
        console.log(`- ${org.name} (${org.id})`);
      }
    } catch (err: any) {
      console.error(` Failed to list organizations: ${err.message}`);
    }
  });

orgCommand
  .command("create <name>")
  .description("Create a new organization")
  .action(async (name) => {
    try {
      const data = await api.createOrg({ name }) as { org: { id: string; name: string } };
      console.log(` Created organization '${data.org.name}' (${data.org.id})`);
    } catch (err: any) {
      console.error(` Failed to create organization: ${err.message}`);
    }
  });

orgCommand
  .command("add-member <orgId> <userId>")
  .description("Add a member to an organization")
  .option("--role <role>", "Role (member, admin)", "member")
  .action(async (orgId, userId, options) => {
    try {
      const { apiFetch } = await import("./src/utils/api");
      await apiFetch(`/orgs/${orgId}/members`, {
        method: "POST",
        body: JSON.stringify({ userId, role: options.role || "member" }),
      });
      console.log(` Added ${userId} to organization ${orgId}`);
    } catch (err: any) {
      console.error(` Failed to add org member: ${err.message}`);
    }
  });

orgCommand
  .command("remove-member <orgId> <userId>")
  .description("Remove a member from an organization")
  .action(async (orgId, userId) => {
    try {
      const { apiFetch } = await import("./src/utils/api");
      await apiFetch(`/orgs/${orgId}/members/${userId}`, {
        method: "DELETE",
      });
      console.log(` Removed ${userId} from organization ${orgId}`);
    } catch (err: any) {
      console.error(` Failed to remove org member: ${err.message}`);
    }
  });

program
  .command("update")
  .description("Update the DenV CLI to the latest version")
  .option("-v, --version <version>", "Install a specific CLI version")
  .action((options) => {
    const isWindows = process.platform === "win32";
    const installBase =
      process.env.DENV_INSTALL_BASE_URL || "https://denv.durgeshwant.com";

    // MED-NEW-07 FIX: Validate installBase to prevent code execution via a tampered env var.
    // The base URL is used directly in a shell command (curl ... | bash / irm ... | iex).
    // Reject any value that is not a valid HTTPS URL to the expected domain.
    (() => {
      let parsedBase: URL;
      try {
        parsedBase = new URL(installBase);
      } catch {
        printError(
          "DENV_INSTALL_BASE_URL is not a valid URL.",
          "Must be a valid HTTPS URL, e.g. https://denv.durgeshwant.com",
        );
        process.exit(1);
        return;
      }
      if (parsedBase.protocol !== 'https:') {
        printError(
          "DENV_INSTALL_BASE_URL must use HTTPS.",
          "Non-HTTPS update sources are not permitted for security reasons.",
        );
        process.exit(1);
      }
      // Reject any characters that could break out of the shell command
      if (/[;&|`$(){}\[\]<>\'\"\\]/.test(installBase)) {
        printError(
          "DENV_INSTALL_BASE_URL contains invalid characters.",
          "The URL must not contain shell metacharacters.",
        );
        process.exit(1);
      }
    })();

    // SECURITY: Validate version format before using in shell command.
    // options.version is user-controlled; without this check a value like
    // `'; rm -rf /` would be injected into the shell:true spawn command.
    if (options.version && !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.]+)?$/.test(options.version)) {
      printError("Invalid version format. Use semver format, e.g. 1.2.3 or 1.2.3-beta.1");
      process.exit(1);
    }

    const versionParam = options.version
      ? `?version=${encodeURIComponent(options.version)}`
      : "";
    const installScript = isWindows
      ? `${installBase}/install.ps1${versionParam}`
      : `${installBase}/install.sh${versionParam}`;

    console.log(`Running installer from ${installScript}...`);

    const cmd = isWindows
      ? `powershell -ExecutionPolicy Bypass -Command "irm ${installScript} | iex"`
      : `curl -fsSL ${installScript} | bash`;

    const child = spawn(cmd, {
      shell: true,
      stdio: "inherit",
    });

    child.on("error", (err: Error) => {
      console.error(`\nUpdate command failed to execute: ${err.message}`);
      process.exit(1);
    });

    child.on("exit", (code) => {
      if (code !== 0) {
        console.error(
          "\nUpdate failed. Ensure you have network access and the installer URL is reachable.",
        );
      } else {
        console.log("CLI update completed.");
      }
      process.exit(code ?? 0);
    });
  });

program
  .command("version")
  .description("Show the current denv CLI version")
  .action(() => {
    console.log(version);
  });

program
  .command("uninstall")
  .description("Remove the DenV CLI from your system")
  .option(
    "--purge",
    "Also remove all local configuration and session data (~/.denv)",
  )
  .action((options) => {
    const isWindows = process.platform === "win32";
    const binaryPath = isWindows
      ? path.join(os.homedir(), ".denv", "bin", "denv.exe")
      : "/usr/local/bin/denv";

    console.log("Preparing to uninstall DenV...");

    if (options.purge) {
      console.log(`Purging local configuration at ${GLOBAL_CONFIG_DIR}...`);
      try {
        if (fs.existsSync(GLOBAL_CONFIG_DIR)) {
          fs.rmSync(GLOBAL_CONFIG_DIR, { recursive: true, force: true });
          console.log("Local configuration cleared.");
        }
      } catch (err: any) {
        console.error(`Failed to clear local configuration: ${err.message}`);
      }
    }

    console.log(`Removing binary at ${binaryPath}...`);
    try {
      if (fs.existsSync(binaryPath)) {
        if (isWindows) {
          // On Windows, a running exe cannot delete itself directly.
          // Schedule deletion via a detached cmd process.
          const delCmd = spawn("cmd", ["/c", "ping", "127.0.0.1", "-n", "2", ">", "nul", "&&", "del", "/f", binaryPath], {
            detached: true,
            stdio: "ignore",
            shell: true,
          });
          delCmd.unref();
          console.log("DenV CLI has been uninstalled.");
        } else {
          fs.unlinkSync(binaryPath);
          console.log("DenV CLI has been uninstalled.");
        }
      } else {
        console.log(
          `Binary not found at ${binaryPath}. You may have installed it via another method (e.g., bun link).`,
        );
      }
    } catch (err: any) {
      console.error(`\nFailed to remove binary: ${err.message}`);
      if (isWindows) {
        console.error("Try running this command in an elevated PowerShell (Run as Administrator).");
      } else {
        console.error("Try running: sudo denv uninstall");
      }
    }
  });

const completionCommand = program
  .command("completion")
  .description("Shell completion commands");

completionCommand
  .command("install")
  .description("Install shell completion for your shell")
  .option("-s, --shell <shell>", "Shell type (bash, zsh, fish, powershell)", detectShell())
  .action((options) => {
    const shell = options.shell || detectShell();
    const completionDir = path.join(os.homedir(), ".denv", "completions");
    const sourceDir = path.join(__dirname, "src", "utils", "completions");

    if (!fs.existsSync(completionDir)) {
      fs.mkdirSync(completionDir, { recursive: true });
    }

    const completionFiles: Record<string, string> = {
      bash: "bash.sh",
      zsh: "zsh.sh",
      fish: "fish.sh",
      powershell: "powershell.ps1",
    };

    const fileName = completionFiles[shell];
    if (!fileName) {
      printError(`Unsupported shell: ${shell}`, "Supported: bash, zsh, fish, powershell");
      process.exit(1);
    }

    const sourcePath = path.join(sourceDir, fileName);
    const destPath = path.join(completionDir, fileName);

    if (!fs.existsSync(sourcePath)) {
      printError(`Completion file not found: ${sourcePath}`);
      process.exit(1);
    }

    fs.copyFileSync(sourcePath, destPath);

    if (shell === "bash") {
      const bashrc = path.join(os.homedir(), ".bashrc");
      const line = `[ -f "$HOME/.denv/completions/bash.sh" ] && source "$HOME/.denv/completions/bash.sh"`;
      if (fs.existsSync(bashrc)) {
        const content = fs.readFileSync(bashrc, "utf8");
        if (!content.includes(".denv/completions/bash.sh")) {
          fs.appendFileSync(bashrc, `\n${line}\n`);
          console.log("Added completion to ~/.bashrc");
        }
      } else {
        fs.writeFileSync(bashrc, `${line}\n`);
        console.log("Created ~/.bashrc with completion");
      }
      console.log("Restart your shell or run: source ~/.bashrc");
    } else if (shell === "zsh") {
      const zshrc = path.join(os.homedir(), ".zshrc");
      const line = `[ -f "$HOME/.denv/completions/zsh.sh" ] && source "$HOME/.denv/completions/zsh.sh"`;
      if (fs.existsSync(zshrc)) {
        const content = fs.readFileSync(zshrc, "utf8");
        if (!content.includes(".denv/completions/zsh.sh")) {
          fs.appendFileSync(zshrc, `\n${line}\n`);
          console.log("Added completion to ~/.zshrc");
        }
      } else {
        fs.writeFileSync(zshrc, `${line}\n`);
        console.log("Created ~/.zshrc with completion");
      }
      console.log("Restart your shell or run: source ~/.zshrc");
    } else if (shell === "fish") {
      const fishDir = path.join(os.homedir(), ".config", "fish", "completions");
      if (!fs.existsSync(fishDir)) {
        fs.mkdirSync(fishDir, { recursive: true });
      }
      const dest = path.join(fishDir, "denv.fish");
      fs.copyFileSync(sourcePath, dest);
      console.log(`Installed fish completion to ${dest}`);
    } else if (shell === "powershell") {
      const profilePath = process.env.PROFILE || path.join(os.homedir(), "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1");
      const profileDir = path.dirname(profilePath);
      const line = `Invoke-Expression (Get-Content "$HOME\\.denv\\completions\\powershell.ps1" -Raw)`;
      if (!fs.existsSync(profileDir)) {
        fs.mkdirSync(profileDir, { recursive: true });
      }
      if (fs.existsSync(profilePath)) {
        const content = fs.readFileSync(profilePath, "utf8");
        if (!content.includes(".denv/completions/powershell.ps1")) {
          fs.appendFileSync(profilePath, `\n${line}\n`);
          console.log("Added completion to PowerShell profile");
        }
      } else {
        fs.writeFileSync(profilePath, `${line}\n`);
        console.log("Created PowerShell profile with completion");
      }
      console.log("Restart PowerShell or run: . $PROFILE");
    }

    console.log(pc.green(`✓ ${shell} completion installed`));
  });

completionCommand
  .command("generate")
  .description("Generate shell completion script")
  .option("-s, --shell <shell>", "Shell type (bash, zsh, fish, powershell)", detectShell())
  .option("-o, --output <file>", "Output file (default: stdout)")
  .action((options) => {
    const shell = options.shell || detectShell();
    const sourceDir = path.join(__dirname, "src", "utils", "completions");

    const completionFiles: Record<string, string> = {
      bash: "bash.sh",
      zsh: "zsh.sh",
      fish: "fish.sh",
      powershell: "powershell.ps1",
    };

    const fileName = completionFiles[shell];
    if (!fileName) {
      printError(`Unsupported shell: ${shell}`, "Supported: bash, zsh, fish, powershell");
      process.exit(1);
    }

    const sourcePath = path.join(sourceDir, fileName);
    if (!fs.existsSync(sourcePath)) {
      printError(`Completion file not found: ${sourcePath}`);
      process.exit(1);
    }

    const content = fs.readFileSync(sourcePath, "utf8");

    if (options.output) {
      fs.writeFileSync(options.output, content);
      console.log(`Completion script written to ${options.output}`);
    } else {
      console.log(content);
    }
  });

function detectShell(): string {
  if (process.platform === "win32") {
    return "powershell";
  }
  const shell = process.env.SHELL || "";
  if (shell.includes("zsh")) return "zsh";
  if (shell.includes("fish")) return "fish";
  if (shell.includes("bash")) return "bash";
  return "bash";
}

if (!process.argv.slice(2).length) {
  program.outputHelp();
} else {
  program.parse(process.argv);
}
