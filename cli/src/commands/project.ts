import crypto from "crypto";
import { apiFetch } from "../utils/api";
import { getIdentity, getUsablePrivateKey, linkProject, requireProjectConfig } from "../utils/config";
import { decryptSymmetric, encryptAsymmetric, decryptAsymmetric, encryptSymmetric } from "../utils/crypto";
import { ALLOWED_ENVIRONMENTS } from "../utils/environment";

// ─── Types ────────────────────────────────────────────────────────────────────
// These match the exact shapes returned by the Synkrypt server.

type UserResponse = {
  id: string;
  publicKey: string;
};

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

type SecretPermissions = Record<string, Array<{
  userId: string;
  canRead: boolean;
  canWrite: boolean;
  publicKey: string;
}>>;

type SecretsWithPermissionsResponse = {
  secrets: Record<string, SecretEntry>;
  secretPermissions: SecretPermissions;
};

// Shape returned by GET /projects/:id and GET /projects/:id/members
type ProjectMember = {
  id: string;           // user UUID — matches u.id in the SQL join
  userId?: string;      // present in some contexts
  role: string;
  ruleTemplateId?: string | null;
  publicKey: string;
  encryptedProjectKey: string | null;
  environments?: string[];
};

type ProjectMembersResponse = {
  project: { id: string; name: string };
  members: ProjectMember[];
};

// ─── Commands ─────────────────────────────────────────────────────────────────

export async function createProjectCommand(projectId: string, options: { org: string }) {
  const identity = getIdentity();
  if (!identity?.publicKey) {
    console.error(" Private key not found. Please run 'synkrypt login' first, or set SYNKRYPT_PRIVATE_KEY.");
    process.exit(1);
  }
  const projectKey = crypto.randomBytes(32).toString("hex");

  // encryptAsymmetric(plaintext, publicKeyPem) — projectKey is the plaintext to encrypt.
  // identity.publicKey is the RSA public key (PEM).
  const encryptedProjectKey = encryptAsymmetric(projectKey, identity.publicKey);

  if (!options.org) {
    console.error(" Missing organization. Use --org <organizationId>");
    process.exit(1);
  }

  try {
    // POST to /orgs/:orgId/projects — server reads orgId from req.params, not body
    const response = await apiFetch<{ project: { id: string; name: string; project_key: string } }>(
      `/orgs/${options.org}/projects`,
      {
        method: "POST",
        body: JSON.stringify({
          name: projectId,
          encryptedProjectKey,
        }),
      }
    );

    const createdProject = response.project;

    linkProject({
      projectId: createdProject.id,
      projectKey: createdProject.project_key || projectKey,
      organizationId: options.org,
      name: createdProject.name || projectId,
    });

    console.log(` Project '${projectId}' created (id: ${createdProject.id}) and linked.`);
  } catch (err: any) {
    console.error(` Failed to create project: ${err.message}`);
  }
}

export function linkProjectCommand(projectId: string, options: { org?: string }) {
  linkProject({
    projectId,
    projectKey: "",
    name: projectId,
    organizationId: options.org,
  });
  console.log(` Linked to project '${projectId}'`);
}

export async function addMemberCommand(targetUserId: string, options: { role?: string; template?: string; environments?: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();

  // Parse environments: default to all three if not specified
  const environments = options.environments
    ? options.environments.split(',').map(e => e.trim()).filter(Boolean)
    : ['dev', 'staging', 'prod'];

  try {
    // 1. Get target user's public key
    const targetUser = await apiFetch<UserResponse>(`/users/${targetUserId}`);

    // 2. Identify current user and get their encrypted project key
    const meData = await apiFetch<{ user: { id: string } }>("/auth/me");
    const myUserId = meData.user?.id;
    if (!myUserId) throw new Error("Could not determine current user identity.");

    const projectData = await apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`);
    const myMember = projectData.members.find((m) => m.id === myUserId);
    if (!myMember?.encryptedProjectKey) {
      throw new Error("Your encrypted project key was not found. Are you a project member?");
    }

    // 3. Decrypt our project key, then re-encrypt it for the new member
    const projectKey = decryptAsymmetric(privateKey, myMember.encryptedProjectKey);
    // encryptAsymmetric(plaintext, publicKeyPem)
    const encryptedProjectKeyForTarget = encryptAsymmetric(projectKey, targetUser.publicKey);

    // 4. Add the new member — server expects { userId, environments[], presetName, encryptedProjectKey }
    await apiFetch(`/projects/${projectId}/members`, {
      method: "POST",
      body: JSON.stringify({
        userId: targetUserId,
        environments,
        presetName: options.role || null,
        encryptedProjectKey: encryptedProjectKeyForTarget,
      }),
    });

    console.log(` Added ${targetUserId} to project ${projectId} with environments: ${environments.join(', ')}`);
  } catch (err: any) {
    console.error(` Failed to add member: ${err.message}`);
  }
}

export async function revokeMemberCommand(targetUserId: string) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();

  try {
    await rotateProjectAndRevokeMember(projectId, targetUserId, privateKey);
    console.log(` Revoked ${targetUserId} from project ${projectId} with key rotation.`);
  } catch (err: any) {
    console.error(` Failed to revoke project member: ${err.message}`);
  }
}

export async function rotateProjectAndRevokeMember(
  projectId: string,
  targetUserId: string,
  privateKey: string
) {
  // 1. Fetch current membership list
  const memberData = await apiFetch<ProjectMembersResponse>(`/projects/${projectId}/members`);
  const targetExists = memberData.members.some((m) => m.id === targetUserId || m.userId === targetUserId);
  if (!targetExists) {
    throw new Error(`User ${targetUserId} is not a member of project ${projectId}`);
  }

  const remainingMembers = memberData.members.filter((m) => m.id !== targetUserId && m.userId !== targetUserId);
  if (remainingMembers.length === 0) {
    throw new Error("Cannot revoke the last remaining project member");
  }

  // 2. Identify ourselves and get our encrypted project key
  const meData = await apiFetch<{ user: { id: string } }>("/auth/me");
  const myUserId = meData.user?.id;
  if (!myUserId) throw new Error("Could not determine current user identity.");

  const myMember = memberData.members.find((m) => m.id === myUserId);
  if (!myMember?.encryptedProjectKey) {
    throw new Error("Cannot rotate: your encrypted project key was not found.");
  }

  // 3. Decrypt the old project key and generate a new one
  const oldProjectKey = decryptAsymmetric(privateKey, myMember.encryptedProjectKey);
  const newProjectKey = crypto.randomBytes(32).toString("hex");

  // 4. For each environment, re-encrypt all secrets under the new key
  for (const environment of ALLOWED_ENVIRONMENTS) {
    const data = await apiFetch<SecretsWithPermissionsResponse>(
      `/projects/${projectId}/secrets?env=${environment}&includePermissions=true`
    );

    for (const [key, secret] of Object.entries(data.secrets)) {
      if (secret.hasSecretGrants) {
        // Per-secret AES key path — rotate that key and re-grant remaining members
        const currentSecretKey = secret.encryptedSecretKey
          ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
          : null;
        if (!currentSecretKey) {
          throw new Error(`Cannot rotate secret '${key}': no access to its secret key`);
        }

        const plaintext = decryptSymmetric(secret.encryptedValue, currentSecretKey);
        const newSecretKey = crypto.randomBytes(32).toString("hex");
        const reEncryptedValue = encryptSymmetric(plaintext, newSecretKey);

        const nextPermissions = (data.secretPermissions[key] || [])
          .filter((grant) => grant.userId !== targetUserId)
          .map((grant) => ({
            userId: grant.userId,
            canRead: grant.canRead,
            canWrite: grant.canWrite,
            // encryptAsymmetric(plaintext, publicKeyPem)
            encryptedSecretKey: encryptAsymmetric(newSecretKey, grant.publicKey),
          }));

        await apiFetch(`/projects/${projectId}/secrets`, {
          method: "POST",
          body: JSON.stringify({
            environment,
            key,
            encryptedValue: reEncryptedValue,
            secretKeyGrants: nextPermissions,
          }),
        });
      } else {
        // Project-master-key path — re-encrypt under the new project key
        const plaintext = decryptSymmetric(secret.encryptedValue, oldProjectKey);
        const reEncryptedValue = encryptSymmetric(plaintext, newProjectKey);

        await apiFetch(`/projects/${projectId}/secrets`, {
          method: "POST",
          body: JSON.stringify({ environment, key, encryptedValue: reEncryptedValue }),
        });
      }
    }
  }

  // 5. Re-issue the new project key to all remaining members
  for (const member of remainingMembers) {
    // encryptAsymmetric(plaintext, publicKeyPem)
    const encryptedProjectKey = encryptAsymmetric(newProjectKey, member.publicKey);
    await apiFetch(`/projects/${projectId}/members`, {
      method: "POST",
      body: JSON.stringify({
        userId: member.id ?? member.userId,
        // Server expects environments[] and presetName — not role/ruleTemplateId
        environments: member.environments ?? ['dev', 'staging', 'prod'],
        presetName: null,
        encryptedProjectKey,
      }),
    });
  }

  // 6. Remove the revoked member
  await apiFetch(`/projects/${projectId}/members/${targetUserId}`, {
    method: "DELETE",
  });

  // 7. Clear the local offline cache for all environments so stale secrets
  //    (encrypted under the old key) are not served after rotation.
  try {
    const { clearSecretCache } = await import('../utils/secretCache');
    for (const environment of ALLOWED_ENVIRONMENTS) {
      clearSecretCache(projectId, environment);
    }
  } catch {
    // Non-fatal: cache will expire naturally via TTL
  }
}

export async function linkGithubRepoCommand(options: { repo: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const repo = options.repo?.trim();
  if (!repo || !repo.includes("/")) {
    console.error(" Invalid repo format. Use --repo owner/name");
    process.exit(1);
  }

  const [repoOwner, repoName] = repo.split("/", 2);

  try {
    await apiFetch(`/projects/${projectId}/github-link`, {
      method: "POST",
      body: JSON.stringify({ repoOwner, repoName }),
    });
    console.log(` Linked GitHub repo ${repoOwner}/${repoName} to project ${projectId}`);
  } catch (err: any) {
    console.error(` Failed to link GitHub repo: ${err.message}`);
  }
}
