/**
 * Secret Rotation CLI Commands
 * 
 * Provides CLI interface for secret rotation:
 * - Manual rotation
 * - Version management
 * - Rotation history
 * - Policy management
 */

import pc from 'picocolors';
import { apiFetch } from '../utils/api';
import { requireProjectConfig } from '../utils/config';
import { assertEnvironment } from '../utils/environment';

interface RotationPolicy {
  id: string;
  secretId?: string;
  secretKey?: string;
  enabled: boolean;
  rotationType: string;
  rotationIntervalDays?: number;
  generationStrategy: string;
  maxVersions: number;
  requireApproval: boolean;
  notifyOnRotation: boolean;
}

interface RotationHistory {
  id: string;
  secretKey?: string;
  environment?: string;
  rotationType: string;
  status: string;
  oldVersion?: number;
  newVersion: number;
  startedAt: string;
  completedAt?: string;
  initiatedByName?: string;
}

interface SecretVersion {
  versionNumber: number;
  createdAt: string;
  rotationType?: string;
  rotatedByName?: string;
  isCompromised: boolean;
}

/**
 * Rotate a secret manually
 */
export async function rotateSecretCommand(
  key: string,
  options: { env: string; value?: string; reason?: string; emergency?: boolean }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || 'dev';
  assertEnvironment(environment);

  try {
    console.log();
    console.log(pc.cyan(`🔄 Rotating secret: ${pc.bold(key)}`));
    console.log(pc.dim(`   Environment: ${environment}`));
    console.log(pc.dim(`   Project: ${projectId}`));
    if (options.emergency) {
      console.log(pc.yellow('   ⚠️  EMERGENCY ROTATION'));
    }
    console.log();

    // Find the secret by key and environment
    const secretsRes = await apiFetch<{ secrets: Array<{ id: string; key: string }> }>(
      `/projects/${projectId}/secrets?environment=${environment}&limit=1000`
    );

    const secret = secretsRes.secrets.find((s: any) => s.key === key);
    if (!secret) {
      console.log(pc.red('✗ Secret not found'));
      console.log();
      process.exit(1);
    }

    // Perform rotation
    const rotateRes = await apiFetch<{
      success: boolean;
      rotationId: string;
      oldVersion?: number;
      newVersion: number;
      message: string;
      error?: string;
    }>(`/projects/${projectId}/secrets/${secret.id}/rotate`, {
      method: 'POST',
      body: JSON.stringify({
        value: options.value,
        reason: options.reason,
        emergency: options.emergency,
      }),
    });

    if (!rotateRes.success) {
      console.log(pc.red(`✗ Rotation failed: ${rotateRes.error || rotateRes.message}`));
      console.log();
      process.exit(1);
    }

    console.log(pc.green('✓ Secret rotated successfully'));
    console.log();
    console.log(pc.dim('  Rotation Details:'));
    console.log(pc.dim(`    • Rotation ID: ${rotateRes.rotationId}`));
    if (rotateRes.oldVersion) {
      console.log(pc.dim(`    • Previous Version: ${rotateRes.oldVersion}`));
    }
    console.log(pc.dim(`    • New Version: ${rotateRes.newVersion}`));
    console.log();

    if (!options.value && !options.emergency) {
      console.log(pc.yellow('  ⚠️  A new random value was generated'));
      console.log(pc.dim('     Use --value to specify a custom value'));
      console.log();
    }
  } catch (err: any) {
    console.log(pc.red(`✗ Error: ${err.message}`));
    console.log();
    process.exit(1);
  }
}

/**
 * Configure rotation policy for a secret
 */
export async function setRotationPolicyCommand(
  key: string,
  options: {
    env: string;
    enabled?: boolean;
    interval?: number;
    strategy?: string;
    maxVersions?: number;
    requireApproval?: boolean;
    autoCleanup?: boolean;
  }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || 'dev';
  assertEnvironment(environment);

  try {
    console.log();
    console.log(pc.cyan(`⚙️  Configuring rotation policy: ${pc.bold(key)}`));
    console.log();

    // Find the secret
    const secretsRes = await apiFetch<{ secrets: Array<{ id: string; key: string }> }>(
      `/projects/${projectId}/secrets?environment=${environment}&limit=1000`
    );

    const secret = secretsRes.secrets.find((s: any) => s.key === key);
    if (!secret) {
      console.log(pc.red('✗ Secret not found'));
      console.log();
      process.exit(1);
    }

    // Check if policy already exists
    const policiesRes = await apiFetch<{ policies: RotationPolicy[] }>(
      `/projects/${projectId}/rotation-policies`
    );

    const existingPolicy = policiesRes.policies.find((p: RotationPolicy) => p.secretId === secret.id);

    const policyData = {
      secretId: secret.id,
      enabled: options.enabled ?? true,
      rotationType: options.interval ? 'automatic' : 'manual',
      rotationIntervalDays: options.interval,
      generationStrategy: options.strategy || 'random',
      maxVersions: options.maxVersions || 10,
      requireApproval: options.requireApproval || false,
      deleteOldVersions: options.autoCleanup ?? true,
      notifyOnRotation: true,
    };

    if (existingPolicy) {
      // Update existing policy
      await apiFetch(`/projects/${projectId}/rotation-policies/${existingPolicy.id}`, {
        method: 'PATCH',
        body: JSON.stringify(policyData),
      });
      console.log(pc.green('✓ Rotation policy updated'));
    } else {
      // Create new policy
      await apiFetch(`/projects/${projectId}/rotation-policies`, {
        method: 'POST',
        body: JSON.stringify(policyData),
      });
      console.log(pc.green('✓ Rotation policy created'));
    }

    console.log();
    console.log(pc.dim('  Policy Configuration:'));
    console.log(pc.dim(`    • Enabled: ${policyData.enabled ? 'Yes' : 'No'}`));
    console.log(pc.dim(`    • Rotation Type: ${policyData.rotationType}`));
    if (policyData.rotationIntervalDays) {
      console.log(pc.dim(`    • Interval: Every ${policyData.rotationIntervalDays} days`));
    }
    console.log(pc.dim(`    • Generation: ${policyData.generationStrategy}`));
    console.log(pc.dim(`    • Max Versions: ${policyData.maxVersions}`));
    console.log(pc.dim(`    • Require Approval: ${policyData.requireApproval ? 'Yes' : 'No'}`));
    console.log(pc.dim(`    • Auto Cleanup: ${policyData.deleteOldVersions ? 'Yes' : 'No'}`));
    console.log();
  } catch (err: any) {
    console.log(pc.red(`✗ Error: ${err.message}`));
    console.log();
    process.exit(1);
  }
}

/**
 * List rotation history for a project or specific secret
 */
export async function rotationHistoryCommand(
  options: { env?: string; secret?: string; limit?: number }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;

  try {
    console.log();
    console.log(pc.cyan('📜 Rotation History'));
    console.log();

    let url = `/projects/${projectId}/rotation-history?limit=${options.limit || 20}`;

    // If secret key provided, find the secret ID first
    if (options.secret && options.env) {
      const secretsRes = await apiFetch<{ secrets: Array<{ id: string; key: string }> }>(
        `/projects/${projectId}/secrets?environment=${options.env}&limit=1000`
      );
      const secret = secretsRes.secrets.find((s: any) => s.key === options.secret);
      if (secret) {
        url += `&secretId=${secret.id}`;
      }
    }

    const historyRes = await apiFetch<{ history: RotationHistory[]; total: number }>(url);

    if (historyRes.history.length === 0) {
      console.log(pc.dim('  No rotation history found'));
      console.log();
      return;
    }

    console.log(pc.dim(`  Showing ${historyRes.history.length} of ${historyRes.total} rotations:`));
    console.log();

    for (const rotation of historyRes.history) {
      const statusColor =
        rotation.status === 'completed'
          ? pc.green
          : rotation.status === 'failed'
            ? pc.red
            : rotation.status === 'pending'
              ? pc.yellow
              : pc.gray;

      console.log(`  ${statusColor('●')} ${pc.bold(rotation.secretKey || 'Bulk Rotation')} ${pc.dim(`(${rotation.environment || 'multiple'})`)}`);
      console.log(pc.dim(`     Type: ${rotation.rotationType} | Status: ${statusColor(rotation.status)}`));
      if (rotation.oldVersion !== undefined) {
        console.log(pc.dim(`     Version: ${rotation.oldVersion} → ${rotation.newVersion}`));
      }
      console.log(pc.dim(`     Started: ${new Date(rotation.startedAt).toLocaleString()}`));
      if (rotation.completedAt) {
        console.log(pc.dim(`     Completed: ${new Date(rotation.completedAt).toLocaleString()}`));
      }
      if (rotation.initiatedByName) {
        console.log(pc.dim(`     By: ${rotation.initiatedByName}`));
      }
      console.log();
    }
  } catch (err: any) {
    console.log(pc.red(`✗ Error: ${err.message}`));
    console.log();
    process.exit(1);
  }
}

/**
 * View secret versions
 */
export async function secretVersionsCommand(
  key: string,
  options: { env: string }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || 'dev';
  assertEnvironment(environment);

  try {
    console.log();
    console.log(pc.cyan(`📋 Version History: ${pc.bold(key)}`));
    console.log(pc.dim(`   Environment: ${environment}`));
    console.log();

    // Find the secret
    const secretsRes = await apiFetch<{ secrets: Array<{ id: string; key: string }> }>(
      `/projects/${projectId}/secrets?environment=${environment}&limit=1000`
    );

    const secret = secretsRes.secrets.find((s: any) => s.key === key);
    if (!secret) {
      console.log(pc.red('✗ Secret not found'));
      console.log();
      process.exit(1);
    }

    const versionsRes = await apiFetch<{ versions: SecretVersion[] }>(
      `/projects/${projectId}/secrets/${secret.id}/versions`
    );

    if (versionsRes.versions.length === 0) {
      console.log(pc.dim('  No version history found'));
      console.log();
      return;
    }

    console.log(pc.dim(`  ${versionsRes.versions.length} versions found:`));
    console.log();

    // Current version (latest)
    const currentVersion = versionsRes.versions[0];
    if (currentVersion) {
      console.log(`${pc.green('▶')} ${pc.bold('Version ' + currentVersion.versionNumber)} ${pc.green('(CURRENT)')}`);
      console.log(pc.dim(`   Created: ${new Date(currentVersion.createdAt).toLocaleString()}`));
      if (currentVersion.rotatedByName) {
        console.log(pc.dim(`   Rotated by: ${currentVersion.rotatedByName}`));
      }
      if (currentVersion.rotationType) {
        console.log(pc.dim(`   Rotation type: ${currentVersion.rotationType}`));
      }
      console.log();
    }

    // Previous versions
    for (const version of versionsRes.versions.slice(1)) {
      const compromised = version.isCompromised ? pc.red(' [COMPROMISED]') : '';
      console.log(`${pc.gray('○')} ${pc.bold('Version ' + version.versionNumber)}${compromised}`);
      console.log(pc.dim(`   Created: ${new Date(version.createdAt).toLocaleString()}`));
      if (version.rotatedByName) {
        console.log(pc.dim(`   Rotated by: ${version.rotatedByName}`));
      }
      console.log();
    }

    console.log(pc.dim('  Use `denv secret rollback <key> <version>` to restore a previous version'));
    console.log();
  } catch (err: any) {
    console.log(pc.red(`✗ Error: ${err.message}`));
    console.log();
    process.exit(1);
  }
}

/**
 * Rollback secret to a specific version
 */
export async function rollbackSecretCommand(
  key: string,
  version: string,
  options: { env: string; reason?: string }
) {
  const config = requireProjectConfig();
  const projectId = config.projectId;
  const environment = options.env || 'dev';
  assertEnvironment(environment);

  try {
    console.log();
    console.log(pc.cyan(`⏮️  Rolling back: ${pc.bold(key)}`));
    console.log(pc.dim(`   Environment: ${environment}`));
    console.log(pc.dim(`   Target Version: ${version}`));
    console.log();

    // Find the secret
    const secretsRes = await apiFetch<{ secrets: Array<{ id: string; key: string }> }>(
      `/projects/${projectId}/secrets?environment=${environment}&limit=1000`
    );

    const secret = secretsRes.secrets.find((s: any) => s.key === key);
    if (!secret) {
      console.log(pc.red('✗ Secret not found'));
      console.log();
      process.exit(1);
    }

    const versionNum = parseInt(version, 10);
    if (isNaN(versionNum) || versionNum < 1) {
      console.log(pc.red('✗ Invalid version number'));
      console.log();
      process.exit(1);
    }

    // Perform rollback
    const rollbackRes = await apiFetch<{
      success: boolean;
      rotationId: string;
      oldVersion?: number;
      newVersion: number;
      message: string;
      error?: string;
    }>(`/projects/${projectId}/secrets/${secret.id}/rollback`, {
      method: 'POST',
      body: JSON.stringify({
        version: versionNum,
        reason: options.reason || `Rollback to version ${versionNum}`,
      }),
    });

    if (!rollbackRes.success) {
      console.log(pc.red(`✗ Rollback failed: ${rollbackRes.error || rollbackRes.message}`));
      console.log();
      process.exit(1);
    }

    console.log(pc.green('✓ Secret rolled back successfully'));
    console.log();
    console.log(pc.dim('  Rollback Details:'));
    console.log(pc.dim(`    • Rotation ID: ${rollbackRes.rotationId}`));
    if (rollbackRes.oldVersion !== undefined) {
      console.log(pc.dim(`    • Previous Version: ${rollbackRes.oldVersion}`));
    }
    console.log(pc.dim(`    • Restored Version: ${rollbackRes.newVersion}`));
    console.log();
    console.log(pc.yellow('  ⚠️  Remember to update any services using this secret'));
    console.log();
  } catch (err: any) {
    console.log(pc.red(`✗ Error: ${err.message}`));
    console.log();
    process.exit(1);
  }
}

/**
 * Get rotation status summary
 */
export async function rotationStatusCommand() {
  const config = requireProjectConfig();
  const projectId = config.projectId;

  try {
    console.log();
    console.log(pc.cyan('📊 Rotation Status'));
    console.log();

    const statusRes = await apiFetch<{
      stats: {
        totalSecrets: number;
        autoRotatedSecrets: number;
        overdueRotations: number;
        activePolicies: number;
        totalRotations30d: number;
        lastRotationAt?: string;
      };
      overdue: Array<{
        id: string;
        key: string;
        environment: string;
        nextScheduledRotation: string;
      }>;
      upcoming: Array<{
        id: string;
        key: string;
        environment: string;
        nextScheduledRotation: string;
      }>;
    }>(`/projects/${projectId}/rotation-status`);

    const { stats, overdue, upcoming } = statusRes;

    // Statistics
    console.log(pc.bold('  Statistics:'));
    console.log(pc.dim(`    • Total Secrets: ${stats.totalSecrets}`));
    console.log(pc.dim(`    • Auto-Rotated: ${stats.autoRotatedSecrets}`));
    console.log(pc.dim(`    • Active Policies: ${stats.activePolicies}`));
    console.log(pc.dim(`    • Rotations (30d): ${stats.totalRotations30d}`));
    if (stats.lastRotationAt) {
      console.log(pc.dim(`    • Last Rotation: ${new Date(stats.lastRotationAt).toLocaleString()}`));
    }
    console.log();

    // Overdue
    if (overdue.length > 0) {
      console.log(pc.red(pc.bold(`  ⚠️  Overdue Rotations (${overdue.length}):`)));
      for (const secret of overdue.slice(0, 5)) {
        console.log(pc.red(`    • ${secret.key} (${secret.environment})`));
        console.log(pc.dim(`      Due: ${new Date(secret.nextScheduledRotation).toLocaleString()}`));
      }
      if (overdue.length > 5) {
        console.log(pc.dim(`      ... and ${overdue.length - 5} more`));
      }
      console.log();
    }

    // Upcoming
    if (upcoming.length > 0) {
      console.log(pc.yellow(pc.bold(`  📅 Upcoming Rotations (${upcoming.length}):`)));
      for (const secret of upcoming.slice(0, 5)) {
        console.log(pc.yellow(`    • ${secret.key} (${secret.environment})`));
        console.log(pc.dim(`      Scheduled: ${new Date(secret.nextScheduledRotation).toLocaleString()}`));
      }
      if (upcoming.length > 5) {
        console.log(pc.dim(`      ... and ${upcoming.length - 5} more`));
      }
      console.log();
    }

    if (overdue.length === 0 && upcoming.length === 0) {
      console.log(pc.green('  ✓ All secrets are up to date'));
      console.log();
    }
  } catch (err: any) {
    console.log(pc.red(`✗ Error: ${err.message}`));
    console.log();
    process.exit(1);
  }
}

export default {
  rotateSecretCommand,
  setRotationPolicyCommand,
  rotationHistoryCommand,
  secretVersionsCommand,
  rollbackSecretCommand,
  rotationStatusCommand,
};
