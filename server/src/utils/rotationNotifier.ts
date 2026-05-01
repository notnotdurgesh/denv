/**
 * Rotation Notifier
 * 
 * Handles webhook notifications and other channel notifications
 * for secret rotation events.
 */

import crypto from 'crypto';
import { query } from '../db/db';
import logger from './logger';

export interface RotationEvent {
  event: string;
  projectId: string;
  secretId?: string;
  rotationId?: string;
  environment?: string;
  secretKey?: string;
  oldVersion?: number;
  newVersion?: number;
  triggeredBy?: string;
  timestamp: string;
  error?: string;
  failureReason?: string;
}

interface WebhookConfig {
  id: string;
  url: string;
  method: string;
  secretHeader: string | null;
  secretValueHash: string | null;
  payloadTemplate: Record<string, any>;
  maxRetries: number;
}

/**
 * Notify all configured webhooks and channels about a rotation event
 */
export async function notifyRotationEvent(event: RotationEvent): Promise<void> {
  try {
    // Get all webhooks configured for this project/secret
    const webhooks = await getApplicableWebhooks(event.projectId, event.secretId, event.event);
    
    // Send notifications to each webhook
    const notificationPromises = webhooks.map(webhook => 
      sendWebhookNotification(webhook, event)
        .catch(err => {
          logger.error({ err, webhookId: webhook.id, event }, 'Webhook notification failed');
          // Update failure count
          updateWebhookStats(webhook.id, false).catch(() => {});
        })
    );
    
    await Promise.allSettled(notificationPromises);
    
  } catch (err) {
    logger.error({ err, event }, 'Failed to process rotation notifications');
  }
}

/**
 * Get webhooks applicable for this event
 */
async function getApplicableWebhooks(
  projectId: string,
  secretId: string | undefined,
  event: string
): Promise<WebhookConfig[]> {
  const params: any[] = [projectId, event];
  let sql = `
    SELECT 
      id, url, method, secret_header, secret_value_hash,
      payload_template, max_retries
    FROM rotation_webhooks
    WHERE project_id = $1
      AND enabled = true
      AND ($2 = ANY(events) OR 'all' = ANY(events))
  `;
  
  if (secretId) {
    // Include both secret-specific and project-wide webhooks
    sql += ' AND (secret_id IS NULL OR secret_id = $3)';
    params.push(secretId);
  } else {
    // Only project-wide webhooks
    sql += ' AND secret_id IS NULL';
  }
  
  const result = await query(sql, params);
  
  return result.rows.map(row => ({
    id: row.id,
    url: row.url,
    method: row.method,
    secretHeader: row.secret_header,
    secretValueHash: row.secret_value_hash,
    payloadTemplate: row.payload_template,
    maxRetries: row.max_retries
  }));
}

/**
 * Send a webhook notification
 */
async function sendWebhookNotification(
  webhook: WebhookConfig,
  event: RotationEvent
): Promise<void> {
  // Validate URL first (SSRF protection)
  const urlValidation = validateWebhookUrl(webhook.url);
  if (!urlValidation.valid) {
    throw new Error(`Invalid webhook URL: ${urlValidation.error}`);
  }
  
  // Build payload from template
  const payload = buildPayload(webhook.payloadTemplate, event);
  
  // Prepare headers
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Denv-SecretRotation/1.0',
    'X-Denv-Event': event.event,
    'X-Denv-Project-Id': event.projectId,
    'X-Denv-Timestamp': event.timestamp,
    'X-Denv-Signature-Version': 'v1'
  };
  
  // Add signature if configured (uses actual secret, not hash)
  if (webhook.secretHeader && webhook.secretValueHash) {
    // Retrieve actual secret from secure storage (implementation depends on your secret management)
    const webhookSecret = await getWebhookSecret(webhook.id);
    if (webhookSecret) {
      const signature = generateSignature(JSON.stringify(payload), webhookSecret);
      headers[webhook.secretHeader] = signature;
    }
  }
  
  // Send request with timeout
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  
  try {
    const response = await fetch(webhook.url, {
      method: webhook.method,
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    
    clearTimeout(timeout);
    
    if (!response.ok) {
      throw new Error(`Webhook returned ${response.status}: ${await response.text()}`);
    }
    
    // Update success stats
    await updateWebhookStats(webhook.id, true);
    
    logger.debug({ webhookId: webhook.id, event: event.event }, 'Webhook notification sent');
  } catch (err) {
    clearTimeout(timeout);
    throw err;
  }
}

/**
 * Retrieve webhook secret from secure storage
 * In production, this should use your secret management system
 */
async function getWebhookSecret(webhookId: string): Promise<string | null> {
  try {
    // For now, store/retrieve from database with encryption
    // In production, use AWS Secrets Manager, HashiCorp Vault, etc.
    const result = await query(
      'SELECT encrypted_secret FROM rotation_webhook_secrets WHERE webhook_id = $1',
      [webhookId]
    );
    
    if (result.rows.length > 0) {
      // Decrypt using server's encryption key
      // Implementation depends on your encryption setup
      return decryptWebhookSecret(result.rows[0].encrypted_secret);
    }
    
    return null;
  } catch (err) {
    logger.error({ err, webhookId }, 'Failed to retrieve webhook secret');
    return null;
  }
}

/**
 * Decrypt webhook secret (placeholder - implement with your encryption)
 */
function decryptWebhookSecret(encrypted: string): string {
  // Implement decryption using your server's master key
  // This is a placeholder - use proper encryption
  return encrypted; // Replace with actual decryption
}

/**
 * Build payload from template with variable substitution
 */
function buildPayload(
  template: Record<string, any>,
  event: RotationEvent
): Record<string, any> {
  const variables: Record<string, string> = {
    event: event.event,
    project_id: event.projectId,
    secret_id: event.secretId || '',
    rotation_id: event.rotationId || '',
    environment: event.environment || '',
    secret_key: event.secretKey || '',
    old_version: event.oldVersion?.toString() || '',
    new_version: event.newVersion?.toString() || '',
    triggered_by: event.triggeredBy || 'system',
    timestamp: event.timestamp,
    error: event.error || '',
    failure_reason: event.failureReason || ''
  };
  
  return substituteVariables(template, variables);
}

/**
 * Recursively substitute variables in template
 */
function substituteVariables(
  obj: any,
  variables: Record<string, string>
): any {
  if (typeof obj === 'string') {
    return obj.replace(/\{\{(\w+)\}\}/g, (match, varName) => {
      return variables[varName] !== undefined ? variables[varName] : match;
    });
  }
  
  if (Array.isArray(obj)) {
    return obj.map(item => substituteVariables(item, variables));
  }
  
  if (typeof obj === 'object' && obj !== null) {
    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = substituteVariables(value, variables);
    }
    return result;
  }
  
  return obj;
}

/**
 * Generate HMAC signature for webhook
 * Uses SHA-256 HMAC with the webhook secret
 */
function generateSignature(payload: string, secret: string): string {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload);
  return 'sha256=' + hmac.digest('hex');
}

/**
 * Validate webhook URL to prevent SSRF attacks
 * Blocks internal IPs, localhost, and non-HTTPS in production
 */
function validateWebhookUrl(url: string): { valid: boolean; error?: string } {
  try {
    const parsed = new URL(url);
    
    // Protocol check
    if (parsed.protocol !== 'https:' && process.env.NODE_ENV === 'production') {
      return { valid: false, error: 'HTTPS required in production' };
    }
    
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { valid: false, error: 'Invalid protocol' };
    }
    
    // Block internal/private IPs
    const hostname = parsed.hostname.toLowerCase();
    const blockedHosts = [
      'localhost', '127.0.0.1', '0.0.0.0', '::1',
      '169.254.169.254', // AWS metadata
      'metadata.google.internal', // GCP metadata
      'metadata', 'metadata.google',
    ];
    
    if (blockedHosts.includes(hostname)) {
      return { valid: false, error: 'Internal addresses not allowed' };
    }
    
    // Block private IP ranges
    const privateIpRegex = /^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.|127\.|0\.0\.0\.0|::1|fc00:|fe80:)/;
    if (privateIpRegex.test(hostname)) {
      return { valid: false, error: 'Private IP addresses not allowed' };
    }
    
    return { valid: true };
  } catch {
    return { valid: false, error: 'Invalid URL format' };
  }
}

/**
 * Update webhook statistics
 */
async function updateWebhookStats(webhookId: string, success: boolean): Promise<void> {
  try {
    if (success) {
      await query(
        `UPDATE rotation_webhooks 
         SET success_count = success_count + 1, last_called_at = now(), last_status_code = 200
         WHERE id = $1`,
        [webhookId]
      );
    } else {
      await query(
        `UPDATE rotation_webhooks 
         SET failure_count = failure_count + 1, last_called_at = now(), last_status_code = 500
         WHERE id = $1`,
        [webhookId]
      );
    }
  } catch (err) {
    logger.error({ err, webhookId }, 'Failed to update webhook stats');
  }
}

/**
 * Send email notifications for rotation events
 */
export async function sendEmailNotifications(
  projectId: string,
  event: RotationEvent,
  notifyRoles: string[]
): Promise<void> {
  try {
    // Get users with specified roles in the project
    const usersResult = await query(
      `SELECT DISTINCT u.id, u.email, u.name
       FROM users u
       JOIN project_members pm ON u.id = pm.user_id
       WHERE pm.project_id = $1 AND pm.role = ANY($2)`,
      [projectId, notifyRoles]
    );
    
    // Queue email notifications (actual sending would be handled by email service)
    for (const user of usersResult.rows) {
      await query(
        `INSERT INTO email_logs (sent_by, to_email, subject, body, metadata)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          'system',
          user.email,
          `Secret Rotation: ${event.secretKey} in ${event.environment}`,
          buildEmailBody(event, user.name),
          { type: 'rotation_notification', event, userId: user.id }
        ]
      );
    }
    
    logger.debug({ 
      projectId, 
      recipientCount: usersResult.rows.length,
      event: event.event 
    }, 'Email notifications queued');
    
  } catch (err) {
    logger.error({ err, projectId, event }, 'Failed to queue email notifications');
  }
}

/**
 * Build email body for rotation notification
 */
function buildEmailBody(event: RotationEvent, userName: string): string {
  const parts = event.event.split('.');
  const action: string = parts[1] ?? 'updated';
  const capitalizedAction = action.charAt(0).toUpperCase() + action.slice(1);
  
  return `
Hello ${userName},

A secret rotation has been ${action} in your project.

Secret: ${event.secretKey}
Environment: ${event.environment}
Previous Version: ${event.oldVersion}
New Version: ${event.newVersion}
Triggered By: ${event.triggeredBy}
Time: ${event.timestamp}

${event.error ? `Error: ${event.error}` : ''}

View details in the Denv dashboard.

---
This is an automated notification from Denv Secret Management.
  `;
}

export default {
  notifyRotationEvent,
  sendEmailNotifications
};
