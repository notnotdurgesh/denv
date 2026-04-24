import { spawn } from "child_process";
import { apiFetch } from "../utils/api";
import { getUsablePrivateKey, requireProjectConfig } from "../utils/config";
import { decryptSymmetric, decryptAsymmetric, type EncryptedPayload } from "../utils/crypto";
import { assertEnvironment } from "../utils/environment";

// ─── Types ────────────────────────────────────────────────────────────────────

type SecretEntry =
  | string  // Legacy: server pre-decrypted the value (master-key path, rare)
  | {
      encryptedValue: EncryptedPayload;
      encryptedSecretKey: string | null;   // RSA-wrapped per-secret AES key (E2EE path)
      hasSecretGrants: boolean;
    };

type SecretsResponse = {
  secrets: Record<string, SecretEntry>;
  limit: number;
  offset: number;
  count: number;
};

// getProject / GET /projects/:id/members both return this shape
type ProjectMember = {
  id: string;            // user UUID
  email: string;
  name: string;
  publicKey: string;
  environments: string[];
  encryptedProjectKey: string | null;
  expires_at: string | null;
};

type ProjectResponse = {
  project: { id: string; name: string };
  members: ProjectMember[];
};

type MeResponse = {
  user: { id: string; email: string; name: string };
};

// ─── Command ──────────────────────────────────────────────────────────────────

export async function runCommand(commandArgs: string[], options: { env: string }) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const privateKey = getUsablePrivateKey();
  const environment = options.env || "dev";
  assertEnvironment(environment);

  if (commandArgs.length === 0) {
    console.error(" No command provided. Usage: synkrypt run <command> [args...]");
    process.exit(1);
  }

  try {
    // Fetch secrets, project members, and current user identity concurrently
    const [secretsData, projectData, meData] = await Promise.all([
      apiFetch<SecretsResponse>(`/projects/${projectId}/secrets/run?env=${environment}`),
      // GET /projects/:id/members returns { project, members } — same handler as GET /projects/:id
      apiFetch<ProjectResponse>(`/projects/${projectId}/members`),
      apiFetch<MeResponse>("/auth/me"),
    ]);

    const currentUserId = meData.user?.id;
    if (!currentUserId) {
      throw new Error("Could not determine current user identity. Is the session valid?");
    }

    // Locate the current user's project membership to retrieve their encrypted project key
    // (used as fallback when a secret has no per-secret grant — legacy master-key path)
    const currentUserMember = projectData.members?.find((m) => m.id === currentUserId);
    const encryptedProjectKey = currentUserMember?.encryptedProjectKey ?? null;
    const projectKey = encryptedProjectKey
      ? decryptAsymmetric(privateKey, encryptedProjectKey)
      : null;

    const env: NodeJS.ProcessEnv = { ...process.env };

    for (const [key, secret] of Object.entries(secretsData.secrets)) {
      // Legacy path: server already decrypted the value (only for master-key mode)
      if (typeof secret === "string") {
        env[key] = secret;
        continue;
      }

      // E2EE path: decrypt the AES key, then decrypt the value
      const aesKeyHex = secret.encryptedSecretKey
        ? decryptAsymmetric(privateKey, secret.encryptedSecretKey)
        : projectKey;

      if (!aesKeyHex) {
        // This secret has neither a per-secret grant nor a project key — cannot decrypt
        console.warn(
          ` Warning: Skipping secret '${key}' — no decryptable key material. ` +
          `You may not have been granted access to this secret.`
        );
        continue;
      }

      try {
        env[key] = decryptSymmetric(secret.encryptedValue, aesKeyHex);
      } catch (err: any) {
        // Non-fatal per-secret: log and skip, don't abort the whole run
        console.warn(` Warning: Failed to decrypt secret '${key}': ${err.message}`);
      }
    }

    const command = commandArgs[0]!;
    console.log(`▶ Running [${environment}]: ${commandArgs.join(" ")}`);

    const child = spawn(command, commandArgs.slice(1), {
      stdio: "inherit",
      env,
      shell: false,  // Never use shell=true — prevents command injection via key/value
    });

    child.once("error", (err: Error) => {
      console.error(` Failed to start '${command}': ${err.message}`);
      process.exit(1);
    });

    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      if (signal) {
        console.error(` Process killed by signal: ${signal}`);
        process.exit(1);
      }
      process.exit(code ?? 0);
    });
  } catch (err: any) {
    console.error(` Failed to run command: ${err.message}`);
    process.exit(1);
  }
}
