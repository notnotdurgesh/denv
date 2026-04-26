import crypto from "crypto";
import fs from "fs";
import { apiFetch } from '../utils/api';
import { requireProjectConfig, getUsablePrivateKey } from '../utils/config';
import { assertEnvironment, ALLOWED_ENVIRONMENTS } from "../utils/environment";
import { encryptSymmetric, decryptSymmetric, decryptAsymmetric, encryptAsymmetric } from "../utils/crypto";
import pc from 'picocolors';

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
  id?: string;
  expires_at?: string;
};

type SecretsResponse = {
  secrets: Array<{
    id: string;
    key: string;
    type: string;
    user_id: string | null;
    is_personal: boolean;
    metadata: any;
    value: string | null;
    encryptedValue: any;
    encryptedSecretKey: string | null;
    canWrite: boolean;
    hasSecretGrants: boolean;
    can_view: boolean;
    created_at: string;
    updated_at: string;
    expires_at?: string;
  }>;
  limit: number;
  offset: number;
  count: number;
  total: number;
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
  options: { env: string; readUsers?: string; writeUsers?: string; dryRun?: boolean }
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

    if (options.dryRun) {
      console.log(pc.cyan("🔍 Dry-run mode - no changes will be made"));
      console.log(`  Project: ${projectId}`);
      console.log(`  Environment: ${environment}`);
      console.log(`  Secret key: ${key}`);
      console.log(`  Secret value: ${value.substring(0, 20)}${value.length > 20 ? "..." : ""}`);
      console.log(`  Read access: ${readUsers ? Array.from(readUsers).join(", ") : "all members"}`);
      console.log(`  Write access: ${writeUsers ? Array.from(writeUsers).join(", ") : "all members"}`);
      console.log(`  Grants to create: ${grants.length}`);
      return;
    }

    await apiFetch(`/projects/${projectId}/secrets`, {
      method: "POST",
      body: JSON.stringify({ key, encryptedValue, environment, secretKeyGrants: grants }),
    });

    console.log(pc.green(`✓ Secret '${key}' stored in '${environment}'`));
  } catch (err: any) {
    console.error(pc.red(`✗ Failed to store secret: ${err.message}`));
  }
}


export async function setOrganizationSecretCommand(
  keyValuePair: string,
  options: { org: string; env: string; project?: string; readUsers?: string; writeUsers?: string; dryRun?: boolean }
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

    if (options.dryRun) {
      console.log(pc.cyan("🔍 Dry-run mode - no changes will be made"));
      console.log(`  Organization: ${options.org}`);
      console.log(`  Project: ${projectId}`);
      console.log(`  Environment: ${environment}`);
      console.log(`  Secret key: ${key}`);
      console.log(`  Secret value: ${value.substring(0, 20)}${value.length > 20 ? "..." : ""}`);
      console.log(`  Read access: ${readUsers ? Array.from(readUsers).join(", ") : "all members"}`);
      console.log(`  Write access: ${writeUsers ? Array.from(writeUsers).join(", ") : "all members"}`);
      console.log(`  Grants to create: ${grants.length}`);
      return;
    }

    await apiFetch(`/projects/${projectId}/secrets`, {
      method: "POST",
      body: JSON.stringify({ key, encryptedValue, environment, secretKeyGrants: grants }),
    });
    console.log(pc.green(`✓ Secret '${key}' stored in project '${projectId}' environment '${environment}'`));
  } catch (err: any) {
    console.error(pc.red(`✗ Failed to store secret: ${err.message}`));
  }
}


export async function updateSecretPermissionsCommand(
  key: string,
  options: { env: string; readUsers?: string; writeUsers?: string; dryRun?: boolean }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();
  const environment = options.env || "dev";
  assertEnvironment(environment);

  try {
    const [projectData, listData, meData] = await Promise.all([
      apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`),
      // listSecrets returns { secrets: Array<SecretEntry> }
      apiFetch<SecretsResponse>(`/projects/${projectId}/secrets?env=${environment}`),
      apiFetch<MeResponse>('/auth/me'),
    ]);

    const secretEntry = listData.secrets.find((s: any) => s.key === key);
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
      secretEntry.encryptedSecretKey
        ? decryptAsymmetric(privateKey, secretEntry.encryptedSecretKey)
        : projectKey;
    if (!currentSecretKey) {
      throw new Error(`Missing decryptable key material for secret '${key}'`);
    }

    const plaintext = secretEntry.value
      ? secretEntry.value
      : decryptSymmetric(secretEntry.encryptedValue, currentSecretKey);

    const readUsers = parseCsv(options.readUsers);
    const writeUsers = parseCsv(options.writeUsers);
    const newSecretKey = crypto.randomBytes(32).toString("hex");
    const encryptedValue = encryptSymmetric(plaintext, newSecretKey);
    const secretKeyGrants = buildSecretKeyGrants(projectData.members, newSecretKey, readUsers, writeUsers);

    if (options.dryRun) {
      console.log(pc.cyan("🔍 Dry-run mode - no changes will be made"));
      console.log(`  Project: ${projectId}`);
      console.log(`  Environment: ${environment}`);
      console.log(`  Secret key: ${key}`);
      console.log(`  Read access: ${readUsers ? Array.from(readUsers).join(", ") : "all members"}`);
      console.log(`  Write access: ${writeUsers ? Array.from(writeUsers).join(", ") : "all members"}`);
      console.log(`  Grants to update: ${secretKeyGrants.length}`);
      return;
    }

    await apiFetch(`/projects/${projectId}/secrets`, {
      method: "POST",
      body: JSON.stringify({
        key,
        environment,
        encryptedValue,
        secretKeyGrants,
      }),
    });

    console.log(pc.green(`✓ Updated permissions for secret '${key}' in '${environment}'`));
  } catch (err: any) {
    console.error(pc.red(`✗ Failed to update secret permissions: ${err.message}`));
  }
}


export async function pullSecretsCommand(options: { env: string; dryRun?: boolean; offline?: boolean }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || "dev";
  assertEnvironment(environment);

  if (options.offline) {
    const { loadSecretCache } = await import("../utils/secretCache");
    const cache = loadSecretCache(projectId, environment);
    if (!cache) {
      console.error(pc.red("✗ No cached secrets found. Run 'denv secret cache --save' first."));
      process.exit(1);
    }

    if (options.dryRun) {
      console.log(pc.cyan("🔍 Offline dry-run mode"));
      console.log(`  Using cached secrets for ${projectId}/${environment}`);
      console.log(`  Secrets: ${Object.keys(cache.secrets).join(", ")}`);
      return;
    }

    let envContent = "";
    for (const [key, value] of Object.entries(cache.secrets)) {
      const safeValue = (value as string).includes('\n') ? JSON.stringify(value) : value;
      envContent += `${key}=${safeValue}\n`;
    }
    fs.writeFileSync(".env", envContent, { mode: 0o600 });
    console.log(pc.green(`✓ .env written from cache for '${environment}' (${Object.keys(cache.secrets).length} secret(s))`));
    return;
  }

  const privateKey = getUsablePrivateKey();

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

    if (options.dryRun) {
      console.log(pc.cyan("🔍 Dry-run mode - no file will be written"));
      console.log(`  Project: ${projectId}`);
      console.log(`  Environment: ${environment}`);
      console.log(`  Secrets to pull: ${Object.keys(data.secrets).length}`);
      console.log("\n  Preview (first 10 secrets):");
      const keys = Object.keys(data.secrets).slice(0, 10);
      for (const key of keys) {
        console.log(`    ${key}=<decrypted>`);
      }
      if (Object.keys(data.secrets).length > 10) {
        console.log(`    ... and ${Object.keys(data.secrets).length - 10} more`);
      }
      return;
    }

    fs.writeFileSync(".env", envContent, { mode: 0o600 });
    console.log(pc.green(`✓ .env written for '${environment}' (${Object.keys(data.secrets).length} secret(s))`));
  } catch (err: any) {
    if (err.isIPAllowlistError) {
      console.log();
      console.log(pc.red('  ✗ Access Denied: ') + pc.white('IP Address Not Whitelisted'));
      console.log();
      console.log(pc.dim(`  Your IP: ${pc.bold(pc.yellow(err.ip))}`));
      console.log(pc.dim(`  ${err.message}`));
      console.log();
      console.log(pc.dim('  Contact the project owner to add your IP to the allowlist.'));
      console.log();
    } else {
      console.error(` Failed to pull secrets: ${err.message}`);
    }
  }
}


export async function migrateLegacySecretsCommand(options: { env?: string; all?: boolean; dryRun?: boolean }) {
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

        if (options.dryRun) {
          console.log(pc.cyan(`  [DRY-RUN] Would migrate: ${key} in ${environment}`));
          migratedCount += 1;
          continue;
        }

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

    if (options.dryRun) {
      console.log(pc.cyan(`\n🔍 Dry-run mode - ${migratedCount} secret(s) would be migrated`));
    } else {
      console.log(pc.green(`✓ Migrated ${migratedCount} legacy secret(s) to per-secret grant mode.`));
    }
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

export async function secretVersionsCommand(key: string, options: { env: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || "dev";
  assertEnvironment(environment);

  console.log();
  console.log(pc.cyan('╔══════════════════════════════════════════════════════════════════════════════╗'));
  console.log(pc.cyan('║') + pc.bold(' Secret Version History ') + pc.cyan('                                                      ║'));
  console.log(pc.cyan('╚══════════════════════════════════════════════════════════════════════════════╝'));
  console.log();
  console.log(pc.dim(`  Secret Key:    ${pc.bold(pc.white(key))}`));
  console.log(pc.dim(`  Environment:   ${pc.bold(pc.yellow(environment))}`));
  console.log(pc.dim(`  Project ID:    ${pc.bold(pc.gray(projectId))}`));
  console.log();

  try {
    console.log(pc.dim('  Fetching secret information...'));
    const listData = await apiFetch<SecretsResponse>(`/projects/${projectId}/secrets?env=${environment}`);
    const secretEntry = listData.secrets.find((s: any) => s.key === key);
    if (!secretEntry) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret '${key}' not found in '${environment}' environment`));
      console.log();
      return;
    }

    const secretId = secretEntry.id;
    if (!secretId) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret ID not available for '${key}'`));
      console.log();
      return;
    }

    console.log(pc.dim('  Fetching version history...'));
    const versionsData = await apiFetch(`/projects/${projectId}/secrets/${secretId}/versions`);
    
    if (!versionsData.versions || versionsData.versions.length === 0) {
      console.log();
      console.log(pc.yellow('  ℹ No version history found for this secret'));
      console.log();
      return;
    }

    console.log();
    console.log(pc.green('  ✓ Version history retrieved successfully'));
    console.log();
    console.log(pc.dim('  ┌────────────────────────────────────────────────────────────────────────────┐'));
    console.log(pc.dim('  │ ') + pc.bold('Version') + pc.dim(' │ ') + pc.bold('Created At') + pc.dim('                │ ') + pc.bold('Created By') + pc.dim('    │'));
    console.log(pc.dim('  ├────────────────────────────────────────────────────────────────────────────┤'));
    
    versionsData.versions.forEach((v: any, index: number) => {
      const date = new Date(v.created_at).toLocaleString();
      const versionNum = pc.bold(pc.cyan(`v${v.version_number}`));
      const createdBy = v.created_by || pc.dim('Unknown');
      const isFirst = index === 0;
      const isLast = index === versionsData.versions.length - 1;
      
      console.log(pc.dim('  │ ') + ` ${versionNum.padEnd(8)}` + pc.dim(' │ ') + `${date.padEnd(30)}` + pc.dim(' │ ') + `${createdBy.padEnd(12)}` + pc.dim(' │'));
    });
    
    console.log(pc.dim('  └────────────────────────────────────────────────────────────────────────────┘'));
    console.log();
    console.log(pc.dim(`  Total versions: ${pc.bold(pc.white(String(versionsData.total)))}`));
    console.log();
  } catch (err: any) {
    console.log();
    if (err.isIPAllowlistError) {
      console.log(pc.red('  ✗ Access Denied: ') + pc.white('IP Address Not Whitelisted'));
      console.log();
      console.log(pc.dim(`  Your IP: ${pc.bold(pc.yellow(err.ip))}`));
      console.log(pc.dim(`  ${err.message}`));
      console.log();
      console.log(pc.dim('  Contact the project owner to add your IP to the allowlist.'));
    } else {
      console.log(pc.red('  ✗ Error: ') + pc.white(err.message));
    }
    console.log();
  }
}

export async function rollbackSecretCommand(key: string, versionNumber: string, options: { env: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || "dev";
  assertEnvironment(environment);

  console.log();
  console.log(pc.cyan('╔══════════════════════════════════════════════════════════════════════════════╗'));
  console.log(pc.cyan('║') + pc.bold(' Secret Rollback ') + pc.cyan('                                                           ║'));
  console.log(pc.cyan('╚══════════════════════════════════════════════════════════════════════════════╝'));
  console.log();
  console.log(pc.dim(`  Secret Key:    ${pc.bold(pc.white(key))}`));
  console.log(pc.dim(`  Target Version: ${pc.bold(pc.cyan(versionNumber))}`));
  console.log(pc.dim(`  Environment:   ${pc.bold(pc.yellow(environment))}`));
  console.log(pc.dim(`  Project ID:    ${pc.bold(pc.gray(projectId))}`));
  console.log();

  try {
    console.log(pc.dim('  Fetching secret information...'));
    const listData = await apiFetch<SecretsResponse>(`/projects/${projectId}/secrets?env=${environment}`);
    const secretEntry = listData.secrets.find((s: any) => s.key === key);
    if (!secretEntry) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret '${key}' not found in '${environment}' environment`));
      console.log();
      return;
    }

    const secretId = secretEntry.id;
    if (!secretId) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret ID not available for '${key}'`));
      console.log();
      return;
    }

    const version = parseInt(versionNumber, 10);
    if (isNaN(version) || version < 1) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Invalid version number: ${versionNumber}`));
      console.log();
      return;
    }

    console.log(pc.dim('  Rolling back secret...'));
    await apiFetch(`/projects/${projectId}/secrets/${secretId}/rollback/${version}`, {
      method: 'POST'
    });

    console.log();
    console.log(pc.green('  ✓ Secret rolled back successfully'));
    console.log();
    console.log(pc.dim('  Details:'));
    console.log(pc.dim(`    • Secret:    ${pc.white(key)}`));
    console.log(pc.dim(`    • Rolled to: ${pc.cyan(`v${version}`)}`));
    console.log(pc.dim(`    • Environment: ${pc.yellow(environment)}`));
    console.log();
    console.log(pc.yellow('  ⚠ Warning: This action cannot be undone. A new version has been created.'));
    console.log();
  } catch (err: any) {
    console.log();
    if (err.isIPAllowlistError) {
      console.log(pc.red('  ✗ Access Denied: ') + pc.white('IP Address Not Whitelisted'));
      console.log();
      console.log(pc.dim(`  Your IP: ${pc.bold(pc.yellow(err.ip))}`));
      console.log(pc.dim(`  ${err.message}`));
      console.log();
      console.log(pc.dim('  Contact the project owner to add your IP to the allowlist.'));
    } else {
      console.log(pc.red('  ✗ Error: ') + pc.white(err.message));
    }
    console.log();
  }
}

export async function setSecretExpirationCommand(key: string, expiresAt: string, options: { env: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || "dev";
  assertEnvironment(environment);

  console.log();
  console.log(pc.cyan('╔══════════════════════════════════════════════════════════════════════════════╗'));
  console.log(pc.cyan('║') + pc.bold(' Secret Expiration ') + pc.cyan('                                                         ║'));
  console.log(pc.cyan('╚══════════════════════════════════════════════════════════════════════════════╝'));
  console.log();
  console.log(pc.dim(`  Secret Key:    ${pc.bold(pc.white(key))}`));
  console.log(pc.dim(`  Expiration:    ${pc.bold(pc.cyan(expiresAt))}`));
  console.log(pc.dim(`  Environment:   ${pc.bold(pc.yellow(environment))}`));
  console.log(pc.dim(`  Project ID:    ${pc.bold(pc.gray(projectId))}`));
  console.log();

  try {
    console.log(pc.dim('  Fetching secret information...'));
    const listData = await apiFetch<SecretsResponse>(`/projects/${projectId}/secrets?env=${environment}`);
    const secretEntry = listData.secrets.find((s: any) => s.key === key);
    if (!secretEntry) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret '${key}' not found in '${environment}' environment`));
      console.log();
      return;
    }

    const secretId = secretEntry.id;
    if (!secretId) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret ID not available for '${key}'`));
      console.log();
      return;
    }

    // Parse expiration date
    let expiresAtValue: string | null = expiresAt.toLowerCase();
    if (expiresAtValue === 'never' || expiresAtValue === 'null') {
      expiresAtValue = null;
    } else {
      const date = new Date(expiresAt);
      if (isNaN(date.getTime())) {
        console.log();
        console.log(pc.red('  ✗ Error: ') + pc.white(`Invalid expiration date format. Use ISO 8601 format (e.g., 2024-12-31T23:59:59Z) or 'never'`));
        console.log();
        return;
      }
      expiresAtValue = date.toISOString();
    }

    console.log(pc.dim('  Setting expiration...'));
    await apiFetch(`/projects/${projectId}/secrets/${secretId}/expiration`, {
      method: 'PATCH',
      body: JSON.stringify({ expires_at: expiresAtValue })
    });

    console.log();
    console.log(pc.green('  ✓ Expiration set successfully'));
    console.log();
    console.log(pc.dim('  Details:'));
    console.log(pc.dim(`    • Secret:      ${pc.white(key)}`));
    console.log(pc.dim(`    • Expires at:  ${expiresAtValue ? pc.cyan(new Date(expiresAtValue).toLocaleString()) : pc.yellow('Never')}`));
    console.log(pc.dim(`    • Environment: ${pc.yellow(environment)}`));
    console.log();
    if (expiresAtValue) {
      const timeUntil = new Date(expiresAtValue).getTime() - Date.now();
      const days = Math.floor(timeUntil / (1000 * 60 * 60 * 24));
      if (days > 0) {
        console.log(pc.dim(`    • Time until:  ${pc.bold(pc.white(`${days} day${days > 1 ? 's' : ''}`))}`));
      }
    }
    console.log();
  } catch (err: any) {
    console.log();
    if (err.isIPAllowlistError) {
      console.log(pc.red('  ✗ Access Denied: ') + pc.white('IP Address Not Whitelisted'));
      console.log();
      console.log(pc.dim(`  Your IP: ${pc.bold(pc.yellow(err.ip))}`));
      console.log(pc.dim(`  ${err.message}`));
      console.log();
      console.log(pc.dim('  Contact the project owner to add your IP to the allowlist.'));
    } else {
      console.log(pc.red('  ✗ Error: ') + pc.white(err.message));
    }
    console.log();
  }
}

export async function secretAccessLogsCommand(key: string, options: { env: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || "dev";
  assertEnvironment(environment);

  console.log();
  console.log(pc.cyan('╔══════════════════════════════════════════════════════════════════════════════╗'));
  console.log(pc.cyan('║') + pc.bold(' Secret Access Logs ') + pc.cyan('                                                         ║'));
  console.log(pc.cyan('╚══════════════════════════════════════════════════════════════════════════════╝'));
  console.log();
  console.log(pc.dim(`  Secret Key:    ${pc.bold(pc.white(key))}`));
  console.log(pc.dim(`  Environment:   ${pc.bold(pc.yellow(environment))}`));
  console.log(pc.dim(`  Project ID:    ${pc.bold(pc.gray(projectId))}`));
  console.log();

  try {
    console.log(pc.dim('  Fetching secret information...'));
    const listData = await apiFetch<SecretsResponse>(`/projects/${projectId}/secrets?env=${environment}`);
    const secretEntry = listData.secrets.find((s: any) => s.key === key);
    if (!secretEntry) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret '${key}' not found in '${environment}' environment`));
      console.log();
      return;
    }

    const secretId = secretEntry.id;
    if (!secretId) {
      console.log();
      console.log(pc.red('  ✗ Error: ') + pc.white(`Secret ID not available for '${key}'`));
      console.log();
      return;
    }

    console.log(pc.dim('  Fetching access logs...'));
    const logsData = await apiFetch(`/projects/${projectId}/secrets/${secretId}/access-logs`);
    
    if (!logsData.logs || logsData.logs.length === 0) {
      console.log();
      console.log(pc.yellow('  ℹ No access logs found for this secret'));
      console.log();
      return;
    }

    console.log();
    console.log(pc.green('  ✓ Access logs retrieved successfully'));
    console.log();
    console.log(pc.dim('  ┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐'));
    console.log(pc.dim('  │ ') + pc.bold('Timestamp') + pc.dim('           │ ') + pc.bold('User') + pc.dim('       │ ') + pc.bold('Action') + pc.dim('   │ ') + pc.bold('IP Address') + pc.dim('    │ ') + pc.bold('System') + pc.dim('       │'));
    console.log(pc.dim('  ├──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤'));
    
    logsData.logs.forEach((log: any) => {
      const date = new Date(log.created_at).toLocaleString();
      const userName = log.user_name || pc.dim('Unknown');
      const actionType = log.access_type.toUpperCase();
      const ipAddress = log.ip_address || pc.dim('N/A');
      
      // Extract system info from metadata
      const systemInfo = log.metadata?.system || {};
      const browser = systemInfo.browser || pc.dim('Unknown');
      const os = systemInfo.os || pc.dim('Unknown');
      const device = systemInfo.device || pc.dim('Unknown');
      const systemString = `${browser} / ${os} / ${device}`;
      
      let actionColor = pc.white;
      if (actionType === 'READ') actionColor = pc.cyan;
      else if (actionType === 'WRITE') actionColor = pc.green;
      else if (actionType === 'DELETE') actionColor = pc.red;
      else if (actionType === 'ROLLBACK') actionColor = pc.yellow;
      
      console.log(pc.dim('  │ ') + `${date.padEnd(22)}` + pc.dim(' │ ') + `${userName.padEnd(12)}` + pc.dim(' │ ') + `${actionColor(actionType.padEnd(8))}` + pc.dim(' │ ') + `${ipAddress.padEnd(13)}` + pc.dim(' │ ') + `${systemString.padEnd(30)}` + pc.dim(' │'));
    });
    
    console.log(pc.dim('  └──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘'));
    console.log();
    console.log(pc.dim(`  Total entries: ${pc.bold(pc.white(String(logsData.total || logsData.logs.length)))}`));
  
    // Show access type summary
    const summary: Record<string, number> = {};
    logsData.logs.forEach((log: any) => {
      const type = log.access_type.toUpperCase();
      summary[type] = (summary[type] || 0) + 1;
    });
    
    if (Object.keys(summary).length > 0) {
      console.log();
      console.log(pc.dim('  Access Summary:'));
      Object.entries(summary).forEach(([type, count]) => {
        let color = pc.white;
        if (type === 'READ') color = pc.cyan;
        else if (type === 'WRITE') color = pc.green;
        else if (type === 'DELETE') color = pc.red;
        else if (type === 'ROLLBACK') color = pc.yellow;
        console.log(pc.dim(`    • ${color(type.padEnd(10))}: ${pc.bold(pc.white(String(count)))}`));
      });
    }

    // Show system fingerprinting summary
    const systemSummary: Record<string, Record<string, number>> = {};
    logsData.logs.forEach((log: any) => {
      const systemInfo = log.metadata?.system || {};
      if (systemInfo.browser) {
        if (!systemSummary.browsers) systemSummary.browsers = {};
        systemSummary.browsers[systemInfo.browser] = (systemSummary.browsers[systemInfo.browser] || 0) + 1;
      }
      if (systemInfo.os) {
        if (!systemSummary.os) systemSummary.os = {};
        systemSummary.os[systemInfo.os] = (systemSummary.os[systemInfo.os] || 0) + 1;
      }
      if (systemInfo.device) {
        if (!systemSummary.devices) systemSummary.devices = {};
        systemSummary.devices[systemInfo.device] = (systemSummary.devices[systemInfo.device] || 0) + 1;
      }
    });

    if (Object.keys(systemSummary).length > 0) {
      console.log();
      console.log(pc.dim('  System Fingerprinting Summary:'));
      
      if (systemSummary.browsers) {
        console.log(pc.dim('    Browsers:'));
        Object.entries(systemSummary.browsers).forEach(([browser, count]) => {
          console.log(pc.dim(`      • ${pc.bold(pc.white(browser))}: ${pc.bold(pc.white(String(count)))}`));
        });
      }
      
      if (systemSummary.os) {
        console.log(pc.dim('    Operating Systems:'));
        Object.entries(systemSummary.os).forEach(([os, count]) => {
          console.log(pc.dim(`      • ${pc.bold(pc.white(os))}: ${pc.bold(pc.white(String(count)))}`));
        });
      }
      
      if (systemSummary.devices) {
        console.log(pc.dim('    Device Types:'));
        Object.entries(systemSummary.devices).forEach(([device, count]) => {
          console.log(pc.dim(`      • ${pc.bold(pc.white(device))}: ${pc.bold(pc.white(String(count)))}`));
        });
      }
    }
    console.log();
  } catch (err: any) {
    console.log();
    if (err.isIPAllowlistError) {
      console.log(pc.red('  ✗ Access Denied: ') + pc.white('IP Address Not Whitelisted'));
      console.log();
      console.log(pc.dim(`  Your IP: ${pc.bold(pc.yellow(err.ip))}`));
      console.log(pc.dim(`  ${err.message}`));
      console.log();
      console.log(pc.dim('  Contact the project owner to add your IP to the allowlist.'));
    } else {
      console.log(pc.red('  ✗ Error: ') + pc.white(err.message));
    }
    console.log();
  }
}

