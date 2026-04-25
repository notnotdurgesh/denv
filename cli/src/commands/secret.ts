import crypto from "crypto";
import fs from "fs";
import { apiFetch } from "../utils/api";
import { getUsablePrivateKey, requireProjectConfig } from "../utils/config";
import { encryptSymmetric, decryptSymmetric, decryptAsymmetric, encryptAsymmetric } from "../utils/crypto";
import { ALLOWED_ENVIRONMENTS, assertEnvironment } from "../utils/environment";

type EncryptedSecretValue = {
  iv: string;
  content: string;
  tag: string;
};

type SecretEntry = {
  encryptedValue: EncryptedSecretValue;
  encryptedSecretKey: string | null;
  canWrite: boolean | null;
  hasSecretGrants: boolean;
};

type SecretsResponse = {
  secrets: Record<string, SecretEntry | string>;
  encryptedProjectKey: string | null;
};

// Shape returned by GET /projects/:id and GET /projects/:id/members
type ProjectMember = {
  id: string;              // user UUID — NOT userId
  email: string;
  name: string;
  publicKey: string;
  environments: string[];
  encryptedProjectKey: string | null;
  expires_at: string | null;
};

type ProjectMembersResponse = {
  project: { id: string; name: string };
  members: ProjectMember[];
};

type MeResponse = {
  user: { id: string; email: string; name: string };
};

function parseCsv(value?: string) {
  if (!value) {
    return null;
  }
  return new Set(
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
}

export function buildSecretKeyGrants(
  members: ProjectMember[],
  secretKey: string,
  readUsers?: Set<string> | null,
  writeUsers?: Set<string> | null
) {
  return members
    .filter((member) => {
      if (!readUsers && !writeUsers) return true;
      return Boolean(readUsers?.has(member.id) || writeUsers?.has(member.id));
    })
    .map((member) => {
      const canRead = !readUsers || readUsers.has(member.id) || Boolean(writeUsers?.has(member.id));
      const canWrite = !writeUsers ? canRead : writeUsers.has(member.id);
      return {
        userId: member.id,
        // CRITICAL FIX: Arguments were swapped — encryptAsymmetric(plaintext, publicKeyPem).
        // member.publicKey is the RSA public key (PEM); secretKey is the AES key to encrypt.
        encryptedSecretKey: encryptAsymmetric(secretKey, member.publicKey),
        canRead,
        canWrite,
      };
    });
}

export async function setSecretCommand(
  keyValuePair: string,
  options: { env: string; readUsers?: string; writeUsers?: string }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();

  // Fix: split on first '=' only — values may contain '=' (base64, URLs, etc.)
  const firstEq = keyValuePair.indexOf('=');
  if (firstEq === -1) {
    console.error(" Invalid format. Use KEY=VALUE");
    process.exit(1);
  }
  const key = keyValuePair.slice(0, firstEq);
  const value = keyValuePair.slice(firstEq + 1);

  const environment = options.env || "dev";
  assertEnvironment(environment);

  if (!key.trim() || value === undefined) {
    console.error(" Invalid format. Use KEY=VALUE");
    process.exit(1);
  }

  try {
    // GET /projects/:id/members returns { project, members }
    const membersData = await apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`);
    const members = membersData.members;
    const readUsers = parseCsv(options.readUsers);
    const writeUsers = parseCsv(options.writeUsers);
    const secretKey = crypto.randomBytes(32).toString("hex");
    const encryptedValue = encryptSymmetric(value, secretKey);
    const grants = buildSecretKeyGrants(members, secretKey, readUsers, writeUsers);

    await apiFetch(`/projects/${projectId}/secrets`, {
      method: "POST",
      body: JSON.stringify({ key, encryptedValue, environment, secretKeyGrants: grants }),
    });

    console.log(` Secret '${key}' stored in '${environment}'`);
  } catch (err: any) {
    console.error(` Failed to store secret: ${err.message}`);
  }
}


export async function setOrganizationSecretCommand(
  keyValuePair: string,
  options: { org: string; env: string; project?: string; readUsers?: string; writeUsers?: string }
) {
  // Fix: split on first '=' only
  const firstEq = keyValuePair.indexOf('=');
  if (firstEq === -1) {
    console.error(" Invalid format. Use KEY=VALUE");
    process.exit(1);
  }
  const key = keyValuePair.slice(0, firstEq);
  const value = keyValuePair.slice(firstEq + 1);

  const environment = options.env || "dev";
  assertEnvironment(environment);

  if (!options.org) {
    console.error(" Missing organization. Use --org <organizationId>");
    process.exit(1);
  }

  if (!key.trim() || value === undefined) {
    console.error(" Invalid format. Use KEY=VALUE");
    process.exit(1);
  }

  // Organization-level secrets are stored in a project within the org.
  // There is no /orgs/:id/secrets endpoint — secrets always belong to a project.
  if (!options.project) {
    console.error(" Organization secrets must be stored in a project. Use --project <projectId> to specify which project.");
    console.error(" Tip: Use 'denv secret set KEY=VALUE --env <env>' when inside a linked project directory.");
    process.exit(1);
  }

  const projectId = options.project;

  try {
    const membersData = await apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`);
    const members = membersData.members;
    const readUsers = parseCsv(options.readUsers);
    const writeUsers = parseCsv(options.writeUsers);
    const secretKey = crypto.randomBytes(32).toString("hex");
    const encryptedValue = encryptSymmetric(value, secretKey);
    const grants = buildSecretKeyGrants(members, secretKey, readUsers, writeUsers);

    await apiFetch(`/projects/${projectId}/secrets`, {
      method: "POST",
      body: JSON.stringify({ key, encryptedValue, environment, secretKeyGrants: grants }),
    });
    console.log(` Secret '${key}' stored in project '${projectId}' environment '${environment}'`);
  } catch (err: any) {
    console.error(` Failed to store secret: ${err.message}`);
  }
}


export async function updateSecretPermissionsCommand(
  key: string,
  options: { env: string; readUsers?: string; writeUsers?: string }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();
  const environment = options.env || "dev";
  assertEnvironment(environment);

  try {
    const [projectData, listData, meData] = await Promise.all([
      apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`),
      // listSecrets returns { secrets: Record<key, SecretEntry | string> }
      apiFetch<SecretsResponse>(`/projects/${projectId}/secrets?env=${environment}`),
      apiFetch<MeResponse>('/auth/me'),
    ]);

    const secretEntry = listData.secrets[key];
    if (!secretEntry) {
      throw new Error(`Secret '${key}' not found in '${environment}'`);
    }

    const currentUserId = meData.user?.id;
    const currentUserMember = projectData.members.find((m) => m.id === currentUserId);
    const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;
    const projectKey = encryptedProjectKey
      ? decryptAsymmetric(privateKey, encryptedProjectKey)
      : null;

    const currentSecretKey =
      typeof secretEntry !== 'string' && secretEntry.encryptedSecretKey
        ? decryptAsymmetric(privateKey, secretEntry.encryptedSecretKey)
        : projectKey;
    if (!currentSecretKey) {
      throw new Error(`Missing decryptable key material for secret '${key}'`);
    }

    const plaintext =
      typeof secretEntry === 'string'
        ? secretEntry
        : decryptSymmetric(secretEntry.encryptedValue, currentSecretKey);

    const readUsers = parseCsv(options.readUsers);
    const writeUsers = parseCsv(options.writeUsers);
    const newSecretKey = crypto.randomBytes(32).toString("hex");
    const encryptedValue = encryptSymmetric(plaintext, newSecretKey);
    const secretKeyGrants = buildSecretKeyGrants(projectData.members, newSecretKey, readUsers, writeUsers);

    await apiFetch(`/projects/${projectId}/secrets`, {
      method: "POST",
      body: JSON.stringify({
        key,
        environment,
        encryptedValue,
        secretKeyGrants,
      }),
    });

    console.log(` Updated permissions for secret '${key}' in '${environment}'`);
  } catch (err: any) {
    console.error(` Failed to update secret permissions: ${err.message}`);
  }
}


export async function pullSecretsCommand(options: { env: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();
  const environment = options.env || "dev";
  assertEnvironment(environment);

  try {
    // GET /projects/:id/secrets/pull returns { secrets: Record<key, SecretEntry | string> }
    // GET /projects/:id/members returns { project, members }
    const [data, projectData, meData] = await Promise.all([
      apiFetch<SecretsResponse>(`/projects/${projectId}/secrets/pull?env=${environment}`),
      apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`),
      apiFetch<MeResponse>('/auth/me')
    ]);

    const currentUserId = meData.user?.id;
    const currentUserMember = projectData.members.find((m) => m.id === currentUserId);
    const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;
    const projectKey = encryptedProjectKey ? decryptAsymmetric(privateKey, encryptedProjectKey) : null;

    let envContent = "";
    for (const [key, secret] of Object.entries(data.secrets)) {
      if (typeof secret === 'string') {
        envContent += `${key}=${secret}\n`;
        continue;
      }

      const decryptedKey = secret.encryptedSecretKey
        ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
        : projectKey;
      if (!decryptedKey) {
        console.warn(` Warning: Skipping '${key}' — no decryptable key material.`);
        continue;
      }
      const value = decryptSymmetric(secret.encryptedValue, decryptedKey);
      // Escape newlines in values so .env file is valid
      const safeValue = value.includes('\n') ? JSON.stringify(value) : value;
      envContent += `${key}=${safeValue}\n`;
    }

    fs.writeFileSync(".env", envContent, { mode: 0o600 });
    console.log(` .env written for '${environment}' (${Object.keys(data.secrets).length} secret(s))`);
  } catch (err: any) {
    console.error(` Failed to pull secrets: ${err.message}`);
  }
}


export async function migrateLegacySecretsCommand(options: { env?: string; all?: boolean }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();

  const environments = options.all
    ? [...ALLOWED_ENVIRONMENTS]
    : [options.env || "dev"];

  if (!options.all) {
    assertEnvironment(environments[0]!);
  }

  try {
    const [projectData, meData] = await Promise.all([
      apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`),
      apiFetch<MeResponse>('/auth/me')
    ]);
    const currentUserId = meData.user?.id;
    const currentUserMember = projectData.members.find((m) => m.id === currentUserId);
    const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;

    let migratedCount = 0;

    for (const environment of environments) {
      const data = await apiFetch<SecretsResponse>(
        `/projects/${projectId}/secrets/pull?env=${environment}`
      );
      
      const projectKey = encryptedProjectKey
        ? decryptAsymmetric(privateKey, encryptedProjectKey)
        : null;

      for (const [key, secret] of Object.entries(data.secrets)) {
        if (typeof secret === 'object' && secret.hasSecretGrants) {
          continue;
        }

        let plaintext: string;
        if (typeof secret === 'string') {
          plaintext = secret;
        } else {
          if (!projectKey) {
            console.warn(` Warning: Skipping legacy secret '${key}' — no project key available.`);
            continue;
          }
          plaintext = decryptSymmetric(secret.encryptedValue, projectKey);
        }
        const secretKey = crypto.randomBytes(32).toString("hex");
        const encryptedValue = encryptSymmetric(plaintext, secretKey);
        const secretKeyGrants = buildSecretKeyGrants(projectData.members, secretKey, null, null);

        await apiFetch(`/projects/${projectId}/secrets`, {
          method: "POST",
          body: JSON.stringify({
            key,
            environment,
            encryptedValue,
            secretKeyGrants,
          }),
        });

        migratedCount += 1;
      }
    }

    console.log(` Migrated ${migratedCount} legacy secret(s) to per-secret grant mode.`);
  } catch (err: any) {
    console.error(` Failed to migrate legacy secrets: ${err.message}`);
  }
}


export async function previewSecretsCommand(options: { env: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || "dev";
  assertEnvironment(environment);

  try {
    // GET /projects/:id/secrets returns { secrets: Record<key, SecretEntry | string> }
    const data = await apiFetch<SecretsResponse>(`/projects/${projectId}/secrets?env=${environment}`);
    
    const secretKeys = Object.keys(data.secrets);
    
    if (secretKeys.length === 0) {
      console.log(` No secrets found in '${environment}' environment`);
      return;
    }

    console.log(` Secrets available in '${environment}' environment (${secretKeys.length} total):`);
    console.log();
    secretKeys.forEach((key, index) => {
      console.log(`   ${index + 1}. ${key}`);
    });
  } catch (err: any) {
    console.error(` Failed to preview secrets: ${err.message}`);
  }
}

