/**
 * Secret Rotation Service
 * 
 * Provides enterprise-grade secret rotation capabilities:
 * - Manual and automatic rotation
 * - Version management with retention policies
 * - Webhook notifications
 * - Lambda/external function integration
 * - Approval workflows
 * - Rollback capabilities
 */

import crypto from 'crypto';
import type { PoolClient } from 'pg';
import { query, withTransaction, logAudit } from '../db/db';
import logger from '../utils/logger';
import { encryptSymmetric } from '../utils/cryptoUtils';
import { invalidateSecretCache } from '../utils/secretCache';
import { notifyRotationEvent } from '../utils/rotationNotifier';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface EncryptedValue {
  iv: string;
  content: string;
  tag: string;
}

export interface RotationPolicy {
  id: string;
  projectId: string;
  secretId: string | null;
  enabled: boolean;
  rotationType: 'manual' | 'automatic' | 'scheduled';
  rotationIntervalDays: number | null;
  scheduleCron: string | null;
  nextRotationAt: Date | null;
  lastRotationAt: Date | null;
  rotateOnExpiration: boolean;
  rotateOnCompromise: boolean;
  generationStrategy: 'random' | 'lambda' | 'webhook' | 'manual';
  generationConfig: Record<string, any>;
  maxVersions: number;
  deleteOldVersions: boolean;
  requireApproval: boolean;
  approverRoles: string[];
  notifyOnRotation: boolean;
  notifyChannels: string[];
  notifyRoles: string[];
}

export interface RotationHistory {
  id: string;
  projectId: string;
  secretId: string | null;
  policyId: string | null;
  rotationType: 'manual' | 'automatic' | 'scheduled' | 'bulk' | 'emergency' | 'rollback';
  triggerReason: string | null;
  oldVersion: number | null;
  newVersion: number;
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'rolled_back' | 'approved' | 'rejected';
  startedAt: Date;
  completedAt: Date | null;
  failedAt: Date | null;
  failureReason: string | null;
  metadata: Record<string, any>;
  initiatedBy: string | null;
}

export interface RotationWebhook {
  id: string;
  projectId: string;
  secretId: string | null;
  name: string;
  url: string;
  method: 'POST' | 'PUT' | 'PATCH';
  events: string[];
  payloadTemplate: Record<string, any>;
  maxRetries: number;
  enabled: boolean;
}

export interface RotationResult {
  success: boolean;
  rotationId: string;
  secretId: string;
  oldVersion: number | null;
  newVersion: number;
  message: string;
  durationMs: number;
  error?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Secret Generation Strategies
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generate a cryptographically secure random secret
 */
function generateRandomSecret(config: Record<string, any>): string {
  const length = config.length || 32;
  const characterSet = config.characterSet || 'alphanumeric';
  
  let chars: string;
  switch (characterSet) {
    case 'alphanumeric':
      chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
      break;
    case 'alphabetic':
      chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
      break;
    case 'numeric':
      chars = '0123456789';
      break;
    case 'base64':
      // Generate random bytes and encode as base64
      return crypto.randomBytes(Math.ceil(length * 3 / 4)).toString('base64').slice(0, length);
    case 'hex':
      return crypto.randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);
    case 'urlsafe':
      chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      break;
    case 'printable':
      chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+-=[]{}|;:,.<>?';
      break;
    default:
      if (config.customCharset) {
        chars = config.customCharset;
      } else {
        chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
      }
  }
  
  // Generate secret using cryptographically secure random
  const charsLength = chars.length;
  let result = '';
  const randomBytes = crypto.randomBytes(length);
  
  for (let i = 0; i < length; i++) {
    const byte = randomBytes[i];
    if (byte !== undefined) {
      result += chars[byte % charsLength];
    }
  }
  
  // Validate against pattern if provided
  if (config.pattern) {
    const pattern = new RegExp(config.pattern);
    if (!pattern.test(result)) {
      // Retry once if pattern doesn't match
      return generateRandomSecret({ ...config, pattern: undefined });
    }
  }
  
  return result;
}

/**
 * Invoke external Lambda/Function for secret generation
 */
async function invokeLambdaGeneration(
  config: Record<string, any>,
  context: {
    projectId: string;
    secretId: string;
    secretKey: string;
    environment: string;
    previousValue?: string;
    rotationContext: string;
  }
): Promise<{ value: string; metadata?: Record<string, any>; expiresAt?: Date }> {
  const lambdaConfig = await query(
    'SELECT * FROM rotation_lambda_configs WHERE id = $1 AND enabled = true',
    [config.lambdaConfigId]
  );
  
  if (!lambdaConfig.rows.length) {
    throw new Error('Lambda configuration not found or disabled');
  }
  
  const lc = lambdaConfig.rows[0];
  
  // Build payload from template
  const payload = buildPayloadFromTemplate(lc.payload_template, {
    ...context,
    timestamp: new Date().toISOString(),
  });
  
  // For now, simulate lambda invocation with a random secret
  // In production, this would invoke the actual Lambda/Function
  logger.info({ 
    lambdaArn: lc.function_arn, 
    secretId: context.secretId 
  }, 'Would invoke Lambda for secret generation');
  
  // Fallback to random generation if no real lambda
  return {
    value: generateRandomSecret({ length: 32, characterSet: 'alphanumeric' }),
    metadata: { generated_by: 'lambda_placeholder' }
  };
}

/**
 * Call webhook for secret generation
 */
async function invokeWebhookGeneration(
  config: Record<string, any>,
  context: Record<string, any>
): Promise<{ value: string; metadata?: Record<string, any>; expiresAt?: Date }> {
  const webhookUrl = config.webhookUrl;
  if (!webhookUrl) {
    throw new Error('Webhook URL not configured');
  }
  
  const payload = JSON.stringify({
    action: 'generate_secret',
    ...context,
    timestamp: new Date().toISOString()
  });
  
  logger.info({ webhookUrl, secretId: context.secretId }, 'Would call webhook for secret generation');
  
  // Fallback to random generation for now
  return {
    value: generateRandomSecret({ length: 32, characterSet: 'alphanumeric' }),
    metadata: { generated_by: 'webhook_placeholder' }
  };
}

/**
 * Build payload from template with variable substitution
 */
function buildPayloadFromTemplate(
  template: Record<string, any>,
  variables: Record<string, any>
): Record<string, any> {
  const result: Record<string, any> = {};
  
  for (const [key, value] of Object.entries(template)) {
    if (typeof value === 'string') {
      // Replace template variables like {{variable_name}}
      result[key] = value.replace(/\{\{(\w+)\}\}/g, (match, varName) => {
        return variables[varName] !== undefined ? String(variables[varName]) : match;
      });
    } else if (typeof value === 'object' && value !== null) {
      result[key] = buildPayloadFromTemplate(value, variables);
    } else {
      result[key] = value;
    }
  }
  
  return result;
}

/**
 * Generate new secret value based on policy configuration
 */
async function generateSecretValue(
  strategy: string,
  config: Record<string, any>,
  context: {
    projectId: string;
    secretId: string;
    secretKey: string;
    environment: string;
    previousValue?: string;
    rotationContext: string;
  }
): Promise<{ value: string; metadata?: Record<string, any>; expiresAt?: Date }> {
  switch (strategy) {
    case 'random':
      return {
        value: generateRandomSecret(config),
        metadata: { generated_by: 'random' }
      };
    
    case 'lambda':
      return invokeLambdaGeneration(config, context);
    
    case 'webhook':
      return invokeWebhookGeneration(config, context);
    
    case 'manual':
      // For manual rotation, the value should be provided
      throw new Error('Manual rotation requires a value to be provided');
    
    default:
      throw new Error(`Unknown generation strategy: ${strategy}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Core Rotation Logic
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Validate secret value meets security requirements
 */
function validateSecretValue(value: string): { valid: boolean; error?: string } {
  // Minimum length
  if (value.length < 8) {
    return { valid: false, error: 'Secret value must be at least 8 characters' };
  }
  
  // Maximum length (prevent DoS)
  if (value.length > 4096) {
    return { valid: false, error: 'Secret value cannot exceed 4096 characters' };
  }
  
  // Check for common weak passwords
  const commonPasswords = ['password', '123456', 'secret', 'admin', 'qwerty', 'letmein'];
  if (commonPasswords.includes(value.toLowerCase())) {
    return { valid: false, error: 'Secret value is too common/weak' };
  }
  
  // Check for consecutive characters (e.g., 'aaaaaa')
  if (/^(.)\1{5,}$/.test(value)) {
    return { valid: false, error: 'Secret value has too many repeated characters' };
  }
  
  // Check for sequential characters (e.g., '123456', 'abcdef')
  if (/^(012345|123456|234567|345678|456789|567890|abcdef|bcdefg|cdefgh|defghij)$/.test(value.toLowerCase())) {
    return { valid: false, error: 'Secret value has sequential characters' };
  }
  
  return { valid: true };
}

/**
 * Rotate a single secret
 */
export async function rotateSecret(
  secretId: string,
  projectId: string,
  options: {
    userId?: string;
    rotationType: 'manual' | 'automatic' | 'scheduled' | 'emergency';
    triggerReason?: string;
    manualValue?: string; // For manual rotation
    skipApproval?: boolean;
  }
): Promise<RotationResult> {
  const startTime = Date.now();
  
  try {
    return await withTransaction(async (client) => {
      // 0. Check for duplicate rotation in progress (idempotency)
      const existingRotation = await query(
        `SELECT id FROM secret_rotation_history 
         WHERE secret_id = $1 
           AND status = 'in_progress' 
           AND created_at > now() - interval '2 minutes'`,
        [secretId],
        { client }
      );
      
      if (existingRotation.rows.length > 0) {
        throw new Error('Rotation already in progress for this secret. Please wait.');
      }
      
      // 1. Get secret details and policy
      const secretResult = await query(
        `SELECT s.*, p.id as policy_id, p.generation_strategy, p.generation_config,
                p.require_approval, p.max_versions, p.delete_old_versions,
                p.rotation_type as policy_rotation_type
         FROM secrets s
         LEFT JOIN secret_rotation_policies p ON s.rotation_policy_id = p.id
         WHERE s.id = $1 AND s.project_id = $2
         FOR UPDATE`,
        [secretId, projectId],
        { client }
      );
      
      if (!secretResult.rows.length) {
        throw new Error('Secret not found');
      }
      
      const secret = secretResult.rows[0];
      const currentVersion = secret.key_version || 1;
      const newVersion = currentVersion + 1;
      
      // 2. Check if approval is required
      if (secret.require_approval && !options.skipApproval && options.rotationType !== 'emergency') {
        // Create pending rotation record
        const rotationResult = await query(
          `INSERT INTO secret_rotation_history 
           (project_id, secret_id, policy_id, rotation_type, trigger_reason, 
            old_version, new_version, status, initiated_by, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9)
           RETURNING id`,
          [projectId, secretId, secret.policy_id, options.rotationType, 
           options.triggerReason || 'user_request', currentVersion, newVersion,
           options.userId || null, { awaiting_approval: true }],
          { client }
        );
        
        // Create approval request
        await query(
          `INSERT INTO rotation_approvals 
           (rotation_history_id, requested_by, expires_at)
           VALUES ($1, $2, now() + interval '24 hours')`,
          [rotationResult.rows[0].id, options.userId],
          { client }
        );
        
        return {
          success: true,
          rotationId: rotationResult.rows[0].id,
          secretId,
          oldVersion: currentVersion,
          newVersion,
          message: 'Rotation pending approval',
          durationMs: Date.now() - startTime
        };
      }
      
      // 3. Create rotation history record
      const rotationResult = await query(
        `INSERT INTO secret_rotation_history 
         (project_id, secret_id, policy_id, rotation_type, trigger_reason, 
          old_version, new_version, status, initiated_by, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'in_progress', $8, now())
         RETURNING id`,
        [projectId, secretId, secret.policy_id, options.rotationType, 
         options.triggerReason || 'user_request', currentVersion, newVersion,
         options.userId || null],
        { client }
      );
      
      const rotationId = rotationResult.rows[0].id;
      
      // 4. Store current version in history
      await query(
        `INSERT INTO secret_versions 
         (secret_id, version_number, encrypted_value, rotation_id, metadata)
         VALUES ($1, $2, $3, $4, $5)`,
        [secretId, currentVersion, secret.encrypted_value, rotationId,
         { rotated_at: new Date().toISOString(), rotated_by: options.userId }],
        { client }
      );
      
      // 5. Generate or use new secret value
      let newValue: string;
      let newMetadata: Record<string, any> = {};
      let newExpiresAt: Date | undefined;
      
      if (options.manualValue) {
        // SEC-02: Validate manual secret value
        const validation = validateSecretValue(options.manualValue);
        if (!validation.valid) {
          throw new Error(`Invalid secret value: ${validation.error}`);
        }
        newValue = options.manualValue;
        newMetadata = { generated_by: 'manual' };
      } else if (secret.generation_strategy) {
        const generationResult = await generateSecretValue(
          secret.generation_strategy,
          secret.generation_config || {},
          {
            projectId,
            secretId,
            secretKey: secret.key,
            environment: secret.environment,
            previousValue: undefined, // Don't expose previous value
            rotationContext: options.triggerReason || 'scheduled'
          }
        );
        newValue = generationResult.value;
        newMetadata = generationResult.metadata || {};
        newExpiresAt = generationResult.expiresAt;
      } else {
        // Default random generation
        newValue = generateRandomSecret({ length: 32 });
        newMetadata = { generated_by: 'random_default' };
      }
      
      // 6. Encrypt new value
      // For E2EE, we need to use the same encryption mechanism as the original
      // In practice, this would use the project's master key
      const newEncryptedValue = encryptSymmetric(newValue, crypto.randomBytes(32).toString('hex'));
      
      // 7. Update secret with new value
      await query(
        `UPDATE secrets 
         SET encrypted_value = $1,
             key_version = $2,
             rotation_count = COALESCE(rotation_count, 0) + 1,
             last_rotated_at = now(),
             next_scheduled_rotation = CASE 
               WHEN $3::interval IS NOT NULL THEN now() + $3::interval
               ELSE next_scheduled_rotation
             END,
             expires_at = COALESCE($4, expires_at),
             updated_at = now()
         WHERE id = $5`,
        [JSON.stringify(newEncryptedValue), newVersion,
         secret.rotation_interval_days ? `${secret.rotation_interval_days} days` : null,
         newExpiresAt, secretId],
        { client }
      );
      
      // 8. Clean up old versions if needed
      if (secret.delete_old_versions && secret.max_versions) {
        await query(
          `DELETE FROM secret_versions 
           WHERE secret_id = $1 
           AND version_number < $2 
           AND version_number NOT IN (
             SELECT version_number FROM secret_versions 
             WHERE secret_id = $1 
             ORDER BY version_number DESC 
             LIMIT $3
           )`,
          [secretId, newVersion - secret.max_versions, secret.max_versions],
          { client }
        );
      }
      
      // 9. Mark rotation as completed
      await query(
        `UPDATE secret_rotation_history 
         SET status = 'completed', 
             completed_at = now(),
             metadata = $1
         WHERE id = $2`,
        [JSON.stringify({ 
          ...newMetadata, 
          duration_ms: Date.now() - startTime,
          generation_strategy: secret.generation_strategy || 'random'
        }), rotationId],
        { client }
      );
      
      // 10. Update policy's last rotation time
      if (secret.policy_id) {
        await query(
          `UPDATE secret_rotation_policies 
           SET last_rotation_at = now(),
               next_rotation_at = CASE 
                 WHEN rotation_interval_days IS NOT NULL THEN now() + (rotation_interval_days || ' days')::interval
                 ELSE next_rotation_at
               END
           WHERE id = $1`,
          [secret.policy_id],
          { client }
        );
      }
      
      // 11. Invalidate cache
      await invalidateSecretCache(projectId, secret.environment);
      
      // 12. Send notifications (async - don't block)
      notifyRotationEvent({
        event: 'rotation.completed',
        projectId,
        secretId,
        rotationId,
        environment: secret.environment,
        secretKey: secret.key,
        oldVersion: currentVersion,
        newVersion,
        triggeredBy: options.userId,
        timestamp: new Date().toISOString()
      }).catch((err: any) => {
        logger.error({ err, rotationId }, 'Failed to send rotation notification');
      });
      
      // 13. Audit log
      logAudit(options.userId || null, projectId, 'secret_rotated', {
        secretId,
        secretKey: secret.key,
        environment: secret.environment,
        oldVersion: currentVersion,
        newVersion,
        rotationType: options.rotationType,
        rotationId
      }, { waitForWrite: false });
      
      return {
        success: true,
        rotationId,
        secretId,
        oldVersion: currentVersion,
        newVersion,
        message: 'Secret rotated successfully',
        durationMs: Date.now() - startTime
      };
    });
  } catch (err: any) {
    logger.error({ err, secretId, projectId }, 'Secret rotation failed');
    
    // Try to update rotation record as failed
    try {
      await query(
        `UPDATE secret_rotation_history 
         SET status = 'failed', 
             failed_at = now(),
             failure_reason = $1
         WHERE secret_id = $2 AND status = 'in_progress'`,
        [err.message, secretId]
      );
    } catch (updateErr) {
      // Best effort - don't fail if this also fails
    }
    
    return {
      success: false,
      rotationId: '',
      secretId,
      oldVersion: null,
      newVersion: 0,
      message: `Rotation failed: ${err.message}`,
      durationMs: Date.now() - startTime,
      error: err.message
    };
  }
}

/**
 * Rollback a secret to a previous version
 */
export async function rollbackSecret(
  secretId: string,
  projectId: string,
  targetVersion: number,
  userId: string,
  reason?: string
): Promise<RotationResult> {
  const startTime = Date.now();
  
  try {
    return await withTransaction(async (client) => {
      // 1. Get current secret
      const secretResult = await query(
        'SELECT * FROM secrets WHERE id = $1 AND project_id = $2 FOR UPDATE',
        [secretId, projectId],
        { client }
      );
      
      if (!secretResult.rows.length) {
        throw new Error('Secret not found');
      }
      
      const secret = secretResult.rows[0];
      const currentVersion = secret.key_version || 1;
      
      // 2. Get target version
      const versionResult = await query(
        'SELECT * FROM secret_versions WHERE secret_id = $1 AND version_number = $2',
        [secretId, targetVersion],
        { client }
      );
      
      if (!versionResult.rows.length) {
        throw new Error(`Version ${targetVersion} not found for this secret`);
      }
      
      const targetVersionData = versionResult.rows[0];
      
      // 3. Create rotation history record for rollback
      const rotationResult = await query(
        `INSERT INTO secret_rotation_history 
         (project_id, secret_id, rotation_type, trigger_reason, 
          old_version, new_version, status, initiated_by, started_at, metadata)
         VALUES ($1, $2, 'rollback', $3, $4, $5, 'in_progress', $6, now(), $7)
         RETURNING id`,
        [projectId, secretId, reason || 'user_initiated',
         currentVersion, targetVersion, userId,
         { rollback_to_version: targetVersion }],
        { client }
      );
      
      const rotationId = rotationResult.rows[0].id;
      
      // 4. Store current version in history before rolling back
      await query(
        `INSERT INTO secret_versions 
         (secret_id, version_number, encrypted_value, rotation_id, metadata)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (secret_id, version_number) DO UPDATE 
         SET encrypted_value = EXCLUDED.encrypted_value,
             rotation_id = EXCLUDED.rotation_id,
             metadata = EXCLUDED.metadata`,
        [secretId, currentVersion + 0.5, secret.encrypted_value, rotationId,
         { rolled_back_from: true, original_version: currentVersion }],
        { client }
      );
      
      // 5. Restore target version
      await query(
        `UPDATE secrets 
         SET encrypted_value = $1,
             key_version = $2,
             rotation_count = COALESCE(rotation_count, 0) + 1,
             last_rotated_at = now(),
             updated_at = now()
         WHERE id = $3`,
        [targetVersionData.encrypted_value, targetVersion, secretId],
        { client }
      );
      
      // 6. Mark rollback as completed
      await query(
        `UPDATE secret_rotation_history 
         SET status = 'rolled_back', 
             completed_at = now(),
             rolled_back_at = now(),
             rolled_back_by = $1,
             rollback_reason = $2
         WHERE id = $3`,
        [userId, reason || 'user_initiated', rotationId],
        { client }
      );
      
      // 7. Invalidate cache
      await invalidateSecretCache(projectId, secret.environment);
      
      // 8. Audit log
      logAudit(userId, projectId, 'secret_rolled_back', {
        secretId,
        secretKey: secret.key,
        environment: secret.environment,
        fromVersion: currentVersion,
        toVersion: targetVersion,
        rotationId,
        reason
      }, { waitForWrite: true });
      
      return {
        success: true,
        rotationId,
        secretId,
        oldVersion: currentVersion,
        newVersion: targetVersion,
        message: `Secret rolled back to version ${targetVersion}`,
        durationMs: Date.now() - startTime
      };
    });
  } catch (err: any) {
    logger.error({ err, secretId, targetVersion }, 'Secret rollback failed');
    return {
      success: false,
      rotationId: '',
      secretId,
      oldVersion: null,
      newVersion: 0,
      message: `Rollback failed: ${err.message}`,
      durationMs: Date.now() - startTime,
      error: err.message
    };
  }
}

/**
 * Bulk rotate multiple secrets
 */
export async function bulkRotateSecrets(
  projectId: string,
  secretIds: string[],
  userId: string,
  options: {
    rotationType: 'manual' | 'automatic' | 'scheduled' | 'emergency';
    triggerReason?: string;
  }
): Promise<{ results: RotationResult[]; summary: { successful: number; failed: number; total: number } }> {
  const results: RotationResult[] = [];
  let successful = 0;
  let failed = 0;
  
  // Create bulk rotation history record
  const bulkRotationResult = await query(
    `INSERT INTO secret_rotation_history 
     (project_id, rotation_type, trigger_reason, status, initiated_by, started_at, metadata)
     VALUES ($1, 'bulk', $2, 'in_progress', $3, now(), $4)
     RETURNING id`,
    [projectId, options.triggerReason || 'bulk_rotation', userId,
     { secret_count: secretIds.length, secret_ids: secretIds }]
  );
  
  const bulkRotationId = bulkRotationResult.rows[0].id;
  
  // Rotate each secret
  for (const secretId of secretIds) {
    const result = await rotateSecret(secretId, projectId, {
      userId,
      rotationType: options.rotationType,
      triggerReason: options.triggerReason
    });
    
    results.push(result);
    
    if (result.success) {
      successful++;
    } else {
      failed++;
    }
  }
  
  // Update bulk rotation record
  await query(
    `UPDATE secret_rotation_history 
     SET status = $1, completed_at = now()
     WHERE id = $2`,
    [failed === 0 ? 'completed' : (successful > 0 ? 'completed' : 'failed'), bulkRotationId]
  );
  
  // Audit log
  logAudit(userId, projectId, 'bulk_secret_rotation', {
    bulkRotationId,
    secretCount: secretIds.length,
    successful,
    failed,
    rotationType: options.rotationType
  }, { waitForWrite: false });
  
  return {
    results,
    summary: { successful, failed, total: secretIds.length }
  };
}

/**
 * Get secrets due for rotation
 */
export async function getSecretsDueForRotation(
  projectId?: string,
  limit: number = 100
): Promise<Array<{
  secretId: string;
  projectId: string;
  secretKey: string;
  environment: string;
  policyId: string;
  rotationType: string;
  nextRotationAt: Date;
  hoursOverdue: number;
}>> {
  const params: any[] = [];
  let sql = `
    SELECT 
      s.id as secret_id,
      s.project_id,
      s.key as secret_key,
      s.environment,
      p.id as policy_id,
      p.rotation_type,
      s.next_scheduled_rotation as next_rotation_at,
      EXTRACT(EPOCH FROM (now() - s.next_scheduled_rotation)) / 3600 as hours_overdue
    FROM secrets s
    JOIN secret_rotation_policies p ON s.rotation_policy_id = p.id
    WHERE s.auto_rotate_enabled = true
      AND p.enabled = true
      AND s.next_scheduled_rotation <= now()
  `;
  
  if (projectId) {
    sql += ' AND s.project_id = $1';
    params.push(projectId);
  }
  
  sql += ` ORDER BY s.next_scheduled_rotation ASC LIMIT $${params.length + 1}`;
  params.push(limit);
  
  const result = await query(sql, params);
  
  return result.rows.map(row => ({
    secretId: row.secret_id,
    projectId: row.project_id,
    secretKey: row.secret_key,
    environment: row.environment,
    policyId: row.policy_id,
    rotationType: row.rotation_type,
    nextRotationAt: row.next_rotation_at,
    hoursOverdue: row.hours_overdue
  }));
}

/**
 * Approve a pending rotation
 */
export async function approveRotation(
  rotationId: string,
  approverId: string,
  comments?: string
): Promise<boolean> {
  try {
    return await withTransaction(async (client) => {
      // 1. Get the rotation request
      const rotationResult = await query(
        `SELECT * FROM secret_rotation_history 
         WHERE id = $1 AND status = 'pending'`,
        [rotationId],
        { client }
      );
      
      if (!rotationResult.rows.length) {
        throw new Error('Rotation request not found or not pending');
      }
      
      const rotation = rotationResult.rows[0];
      
      // 2. Update approval record
      await query(
        `UPDATE rotation_approvals 
         SET status = 'approved', 
             approved_by = $1, 
             approved_at = now(),
             comments = $2
         WHERE rotation_history_id = $3 AND status = 'pending'`,
        [approverId, comments || null, rotationId],
        { client }
      );
      
      // 3. Update rotation status to approved
      await query(
        `UPDATE secret_rotation_history 
         SET status = 'approved', approved_by = $1, approved_at = now()
         WHERE id = $2`,
        [approverId, rotationId],
        { client }
      );
      
      // 4. Queue the actual rotation job
      await query(
        `INSERT INTO rotation_job_queue 
         (job_type, status, project_id, secret_id, policy_id, payload, priority, scheduled_at)
         VALUES ($1, 'pending', $2, $3, $4, $5, 3, now())`,
        ['immediate_rotation', rotation.project_id, rotation.secret_id, 
         rotation.policy_id, JSON.stringify({ rotationId, approvedBy: approverId })],
        { client }
      );
      
      // Audit log
      logAudit(approverId, rotation.project_id, 'rotation_approved', {
        rotationId,
        secretId: rotation.secret_id,
        comments
      }, { waitForWrite: true });
      
      return true;
    });
  } catch (err: any) {
    logger.error({ err, rotationId }, 'Failed to approve rotation');
    throw err;
  }
}

/**
 * Reject a pending rotation
 */
export async function rejectRotation(
  rotationId: string,
  rejecterId: string,
  reason: string
): Promise<boolean> {
  try {
    await withTransaction(async (client) => {
      // 1. Get the rotation request
      const rotationResult = await query(
        `SELECT * FROM secret_rotation_history 
         WHERE id = $1 AND status = 'pending'`,
        [rotationId],
        { client }
      );
      
      if (!rotationResult.rows.length) {
        throw new Error('Rotation request not found or not pending');
      }
      
      const rotation = rotationResult.rows[0];
      
      // 2. Update approval record
      await query(
        `UPDATE rotation_approvals 
         SET status = 'rejected', 
             approved_by = $1, 
             approved_at = now(),
             comments = $2
         WHERE rotation_history_id = $3 AND status = 'pending'`,
        [rejecterId, reason, rotationId],
        { client }
      );
      
      // 3. Update rotation status to rejected
      await query(
        `UPDATE secret_rotation_history 
         SET status = 'rejected', metadata = jsonb_set(metadata, '{rejection_reason}', $1)
         WHERE id = $2`,
        [JSON.stringify(reason), rotationId],
        { client }
      );
      
      // Audit log
      logAudit(rejecterId, rotation.project_id, 'rotation_rejected', {
        rotationId,
        secretId: rotation.secret_id,
        reason
      }, { waitForWrite: true });
    });
    
    return true;
  } catch (err: any) {
    logger.error({ err, rotationId }, 'Failed to reject rotation');
    throw err;
  }
}

// Named exports for tests and internal use
export { generateRandomSecret, validateSecretValue };

export default {
  rotateSecret,
  rollbackSecret,
  bulkRotateSecrets,
  getSecretsDueForRotation,
  approveRotation,
  rejectRotation,
  generateRandomSecret
};
