/**
 * Secret Rotation Controller
 * 
 * API endpoints for managing secret rotation:
 * - CRUD for rotation policies
 * - Manual/bulk rotation
 * - Version history and rollback
 * - Webhook management
 * - Approval workflows
 */

import type { Request, Response } from 'express';
import { query, logAudit, withTransaction } from '../db/db';
import logger from '../utils/logger';
import { 
  rotateSecret, 
  rollbackSecret, 
  bulkRotateSecrets,
  getSecretsDueForRotation,
  approveRotation,
  rejectRotation
} from '../services/secretRotationService';
import { notifyRotationEvent } from '../utils/rotationNotifier';
import { invalidateSecretCache } from '../utils/secretCache';

// ─────────────────────────────────────────────────────────────────────────────
// Helper Functions
// ─────────────────────────────────────────────────────────────────────────────

async function getProjectWithAccess(projectId: string, userId: string, userRole: string, environment?: string) {
  // Platform admins have access to everything
  if (userRole === 'admin') {
    const project = await query('SELECT * FROM projects WHERE id = $1', [projectId]);
    return project.rows[0] || null;
  }
  
  // Check project membership
  const member = await query(
    `SELECT pm.*, p.name as project_name
     FROM project_members pm
     JOIN projects p ON pm.project_id = p.id
     WHERE pm.project_id = $1 AND pm.user_id = $2`,
    [projectId, userId]
  );
  
  if (!member.rows.length) return null;
  
  // Check environment access if specified
  if (environment && !member.rows[0].environments.includes(environment) && member.rows[0].role !== 'admin') {
    return null;
  }
  
  return member.rows[0];
}

function isOwnerOrAdmin(projectId: string, userId: string, userRole: string, projectMember?: any): boolean {
  if (userRole === 'admin') return true;
  if (projectMember?.role === 'owner' || projectMember?.role === 'admin') return true;
  return false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Rotation Policy Endpoints
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-policies - List all policies
export const listRotationPolicies = async (req: any, res: Response) => {
  const { projectId } = req.params;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    const result = await query(
      `SELECT 
        p.*,
        s.key as secret_key,
        s.environment as secret_environment,
        u.name as created_by_name
       FROM secret_rotation_policies p
       LEFT JOIN secrets s ON p.secret_id = s.id
       LEFT JOIN users u ON p.created_by = u.id
       WHERE p.project_id = $1
       ORDER BY p.created_at DESC`,
      [projectId]
    );
    
    // Map to camelCase
    const policies = result.rows.map(row => ({
      id: row.id,
      projectId: row.project_id,
      secretId: row.secret_id,
      secretKey: row.secret_key,
      secretEnvironment: row.secret_environment,
      enabled: row.enabled,
      rotationType: row.rotation_type,
      rotationIntervalDays: row.rotation_interval_days,
      scheduleCron: row.schedule_cron,
      nextRotationAt: row.next_rotation_at,
      lastRotationAt: row.last_rotation_at,
      rotateOnExpiration: row.rotate_on_expiration,
      rotateOnCompromise: row.rotate_on_compromise,
      generationStrategy: row.generation_strategy,
      generationConfig: row.generation_config,
      maxVersions: row.max_versions,
      deleteOldVersions: row.delete_old_versions,
      requireApproval: row.require_approval,
      approverRoles: row.approver_roles,
      notifyOnRotation: row.notify_on_rotation,
      notifyChannels: row.notify_channels,
      notifyRoles: row.notify_roles,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      createdBy: row.created_by,
      createdByName: row.created_by_name
    }));
    
    res.json({ policies });
  } catch (err: any) {
    logger.error({ err, projectId }, 'Failed to list rotation policies');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/rotation-policies - Create new policy
export const createRotationPolicy = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const policyData = req.body;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can create rotation policies.' });
    }
    
    // Validate secret_id if provided
    if (policyData.secretId) {
      const secretCheck = await query(
        'SELECT id FROM secrets WHERE id = $1 AND project_id = $2',
        [policyData.secretId, projectId]
      );
      if (!secretCheck.rows.length) {
        return res.status(404).json({ error: 'Secret not found.' });
      }
    }
    
    const result = await query(
      `INSERT INTO secret_rotation_policies 
       (project_id, secret_id, enabled, rotation_type, rotation_interval_days, schedule_cron,
        rotate_on_expiration, rotate_on_compromise, generation_strategy, generation_config,
        max_versions, delete_old_versions, require_approval, approver_roles,
        notify_on_rotation, notify_channels, notify_roles, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       RETURNING *`,
      [
        projectId,
        policyData.secretId || null,
        policyData.enabled ?? false,
        policyData.rotationType || 'manual',
        policyData.rotationIntervalDays || null,
        policyData.scheduleCron || null,
        policyData.rotateOnExpiration ?? false,
        policyData.rotateOnCompromise ?? true,
        policyData.generationStrategy || 'random',
        JSON.stringify(policyData.generationConfig || {}),
        policyData.maxVersions || 10,
        policyData.deleteOldVersions ?? true,
        policyData.requireApproval ?? false,
        policyData.approverRoles || ['owner', 'admin'],
        policyData.notifyOnRotation ?? true,
        policyData.notifyChannels || ['email', 'webhook'],
        policyData.notifyRoles || ['owner', 'admin'],
        req.user.id
      ]
    );
    
    logAudit(req.user.id, projectId, 'rotation_policy_created', {
      policyId: result.rows[0].id,
      secretId: policyData.secretId,
      rotationType: policyData.rotationType
    }, { waitForWrite: true });
    
    res.status(201).json({ 
      policy: {
        id: result.rows[0].id,
        projectId: result.rows[0].project_id,
        secretId: result.rows[0].secret_id,
        enabled: result.rows[0].enabled,
        rotationType: result.rows[0].rotation_type,
        rotationIntervalDays: result.rows[0].rotation_interval_days,
        generationStrategy: result.rows[0].generation_strategy,
        maxVersions: result.rows[0].max_versions,
        requireApproval: result.rows[0].require_approval
      }
    });
  } catch (err: any) {
    logger.error({ err, projectId }, 'Failed to create rotation policy');
    if (err.message?.includes('duplicate key')) {
      return res.status(409).json({ error: 'A policy already exists for this secret/project.' });
    }
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/rotation-policies/:policyId - Get single policy
export const getRotationPolicy = async (req: any, res: Response) => {
  const { projectId, policyId } = req.params;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    const result = await query(
      `SELECT p.*, s.key as secret_key
       FROM secret_rotation_policies p
       LEFT JOIN secrets s ON p.secret_id = s.id
       WHERE p.id = $1 AND p.project_id = $2`,
      [policyId, projectId]
    );
    
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Policy not found.' });
    }
    
    const row = result.rows[0];
    res.json({
      policy: {
        id: row.id,
        projectId: row.project_id,
        secretId: row.secret_id,
        secretKey: row.secret_key,
        enabled: row.enabled,
        rotationType: row.rotation_type,
        rotationIntervalDays: row.rotation_interval_days,
        scheduleCron: row.schedule_cron,
        nextRotationAt: row.next_rotation_at,
        lastRotationAt: row.last_rotation_at,
        rotateOnExpiration: row.rotate_on_expiration,
        rotateOnCompromise: row.rotate_on_compromise,
        generationStrategy: row.generation_strategy,
        generationConfig: row.generation_config,
        maxVersions: row.max_versions,
        deleteOldVersions: row.delete_old_versions,
        requireApproval: row.require_approval,
        approverRoles: row.approver_roles,
        notifyOnRotation: row.notify_on_rotation,
        notifyChannels: row.notify_channels,
        notifyRoles: row.notify_roles,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    });
  } catch (err: any) {
    logger.error({ err, policyId }, 'Failed to get rotation policy');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// PATCH /projects/:projectId/rotation-policies/:policyId - Update policy
export const updateRotationPolicy = async (req: any, res: Response) => {
  const { projectId, policyId } = req.params;
  const updates = req.body;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can update rotation policies.' });
    }
    
    // Build dynamic update query
    const setClauses: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;
    
    const fieldMapping: Record<string, string> = {
      enabled: 'enabled',
      rotationType: 'rotation_type',
      rotationIntervalDays: 'rotation_interval_days',
      scheduleCron: 'schedule_cron',
      rotateOnExpiration: 'rotate_on_expiration',
      rotateOnCompromise: 'rotate_on_compromise',
      generationStrategy: 'generation_strategy',
      generationConfig: 'generation_config',
      maxVersions: 'max_versions',
      deleteOldVersions: 'delete_old_versions',
      requireApproval: 'require_approval',
      approverRoles: 'approver_roles',
      notifyOnRotation: 'notify_on_rotation',
      notifyChannels: 'notify_channels',
      notifyRoles: 'notify_roles'
    };
    
    for (const [key, dbField] of Object.entries(fieldMapping)) {
      if (updates[key] !== undefined) {
        setClauses.push(`${dbField} = $${paramIndex}`);
        values.push(key === 'generationConfig' ? JSON.stringify(updates[key]) : updates[key]);
        paramIndex++;
      }
    }
    
    if (setClauses.length === 0) {
      return res.status(400).json({ error: 'No valid fields to update.' });
    }
    
    values.push(policyId, projectId);
    
    const result = await query(
      `UPDATE secret_rotation_policies 
       SET ${setClauses.join(', ')}
       WHERE id = $${paramIndex} AND project_id = $${paramIndex + 1}
       RETURNING *`,
      values
    );
    
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Policy not found.' });
    }
    
    logAudit(req.user.id, projectId, 'rotation_policy_updated', {
      policyId,
      updates: Object.keys(updates)
    }, { waitForWrite: true });
    
    res.json({ success: true, policy: result.rows[0] });
  } catch (err: any) {
    logger.error({ err, policyId }, 'Failed to update rotation policy');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /projects/:projectId/rotation-policies/:policyId - Delete policy
export const deleteRotationPolicy = async (req: any, res: Response) => {
  const { projectId, policyId } = req.params;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can delete rotation policies.' });
    }
    
    // Clear policy reference from secrets
    await query(
      'UPDATE secrets SET rotation_policy_id = NULL, auto_rotate_enabled = false WHERE rotation_policy_id = $1',
      [policyId]
    );
    
    const result = await query(
      'DELETE FROM secret_rotation_policies WHERE id = $1 AND project_id = $2 RETURNING id',
      [policyId, projectId]
    );
    
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Policy not found.' });
    }
    
    logAudit(req.user.id, projectId, 'rotation_policy_deleted', { policyId }, { waitForWrite: true });
    
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err, policyId }, 'Failed to delete rotation policy');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Rotation Execution Endpoints
// ─────────────────────────────────────────────────────────────────────────────

// POST /projects/:projectId/secrets/:secretId/rotate - Rotate a single secret
export const rotateSingleSecret = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  const { value, reason, emergency } = req.body || {};
  
  try {
    const secretResult = await query(
      'SELECT environment FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    
    if (!secretResult.rows.length) {
      return res.status(404).json({ error: 'Secret not found.' });
    }
    
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretResult.rows[0].environment);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    const result = await rotateSecret(secretId, projectId, {
      userId: req.user.id,
      rotationType: emergency ? 'emergency' : 'manual',
      triggerReason: reason,
      manualValue: value
    });
    
    if (!result.success) {
      return res.status(500).json({ error: result.message, details: result.error });
    }
    
    res.json(result);
  } catch (err: any) {
    logger.error({ err, secretId, projectId }, 'Failed to rotate secret');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secrets/rotate - Bulk rotate secrets
export const bulkRotate = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { secretIds, reason } = req.body || {};
  
  if (!Array.isArray(secretIds) || secretIds.length === 0) {
    return res.status(400).json({ error: 'secretIds array is required.' });
  }
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can perform bulk rotation.' });
    }
    
    const result = await bulkRotateSecrets(projectId, secretIds, req.user.id, {
      rotationType: 'manual',
      triggerReason: reason || 'bulk_rotation_request'
    });
    
    res.json(result);
  } catch (err: any) {
    logger.error({ err, projectId, secretCount: secretIds?.length }, 'Failed to bulk rotate secrets');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secrets/:secretId/rollback - Rollback to previous version
export const rollbackSecretVersion = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  const { version, reason } = req.body || {};
  
  if (!version || typeof version !== 'number') {
    return res.status(400).json({ error: 'version number is required.' });
  }
  
  try {
    const secretResult = await query(
      'SELECT environment FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    
    if (!secretResult.rows.length) {
      return res.status(404).json({ error: 'Secret not found.' });
    }
    
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretResult.rows[0].environment);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can rollback secrets.' });
    }
    
    const result = await rollbackSecret(secretId, projectId, version, req.user.id, reason);
    
    if (!result.success) {
      return res.status(500).json({ error: result.message, details: result.error });
    }
    
    res.json(result);
  } catch (err: any) {
    logger.error({ err, secretId, version }, 'Failed to rollback secret');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Rotation History Endpoints
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-history - List rotation history
export const listRotationHistory = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { secretId, limit = 50, offset = 0 } = req.query;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    let sql = `
      SELECT 
        h.*,
        s.key as secret_key,
        s.environment,
        u.name as initiated_by_name,
        approver.name as approved_by_name
      FROM secret_rotation_history h
      LEFT JOIN secrets s ON h.secret_id = s.id
      LEFT JOIN users u ON h.initiated_by = u.id
      LEFT JOIN users approver ON h.approved_by = approver.id
      WHERE h.project_id = $1
    `;
    const params: any[] = [projectId];
    
    if (secretId) {
      sql += ' AND h.secret_id = $2';
      params.push(secretId);
    }
    
    sql += ' ORDER BY h.created_at DESC LIMIT $' + (params.length + 1) + ' OFFSET $' + (params.length + 2);
    params.push(Math.min(Number(limit), 100), Number(offset));
    
    const result = await query(sql, params);
    
    // Get total count
    const countResult = await query(
      'SELECT COUNT(*) as total FROM secret_rotation_history WHERE project_id = $1' + (secretId ? ' AND secret_id = $2' : ''),
      secretId ? [projectId, secretId] : [projectId]
    );
    
    const history = result.rows.map(row => ({
      id: row.id,
      projectId: row.project_id,
      secretId: row.secret_id,
      secretKey: row.secret_key,
      environment: row.environment,
      policyId: row.policy_id,
      rotationType: row.rotation_type,
      triggerReason: row.trigger_reason,
      oldVersion: row.old_version,
      newVersion: row.new_version,
      status: row.status,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      failedAt: row.failed_at,
      failureReason: row.failure_reason,
      metadata: row.metadata,
      initiatedBy: row.initiated_by,
      initiatedByName: row.initiated_by_name,
      approvedBy: row.approved_by,
      approvedByName: row.approved_by_name,
      approvedAt: row.approved_at,
      rolledBackAt: row.rolled_back_at,
      rolledBackBy: row.rolled_back_by,
      rollbackReason: row.rollback_reason,
      createdAt: row.created_at
    }));
    
    res.json({
      history,
      total: parseInt(countResult.rows[0].total, 10),
      limit: Number(limit),
      offset: Number(offset)
    });
  } catch (err: any) {
    logger.error({ err, projectId }, 'Failed to list rotation history');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/secrets/:secretId/versions - List secret versions
export const listSecretVersions = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  
  try {
    const secretResult = await query(
      'SELECT environment FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    
    if (!secretResult.rows.length) {
      return res.status(404).json({ error: 'Secret not found.' });
    }
    
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretResult.rows[0].environment);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    const result = await query(
      `SELECT 
        v.*,
        h.rotation_type,
        h.status as rotation_status,
        h.initiated_by,
        u.name as rotated_by_name
      FROM secret_versions v
      LEFT JOIN secret_rotation_history h ON v.rotation_id = h.id
      LEFT JOIN users u ON h.initiated_by = u.id
      WHERE v.secret_id = $1
      ORDER BY v.version_number DESC`,
      [secretId]
    );
    
    const versions = result.rows.map(row => ({
      id: row.id,
      secretId: row.secret_id,
      versionNumber: row.version_number,
      createdAt: row.created_at,
      rotationId: row.rotation_id,
      rotationType: row.rotation_type,
      rotationStatus: row.rotation_status,
      rotatedBy: row.initiated_by,
      rotatedByName: row.rotated_by_name,
      isCompromised: row.is_compromised,
      compromisedAt: row.compromised_at,
      compromisedReason: row.compromised_reason,
      metadata: row.metadata
    }));
    
    res.json({ versions });
  } catch (err: any) {
    logger.error({ err, secretId }, 'Failed to list secret versions');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Management Endpoints
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-webhooks - List webhooks
export const listRotationWebhooks = async (req: any, res: Response) => {
  const { projectId } = req.params;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    const result = await query(
      `SELECT 
        w.*,
        s.key as secret_key,
        u.name as created_by_name
       FROM rotation_webhooks w
       LEFT JOIN secrets s ON w.secret_id = s.id
       LEFT JOIN users u ON w.created_by = u.id
       WHERE w.project_id = $1
       ORDER BY w.created_at DESC`,
      [projectId]
    );
    
    const webhooks = result.rows.map(row => ({
      id: row.id,
      projectId: row.project_id,
      secretId: row.secret_id,
      secretKey: row.secret_key,
      name: row.name,
      url: row.url,
      method: row.method,
      events: row.events,
      maxRetries: row.max_retries,
      enabled: row.enabled,
      lastCalledAt: row.last_called_at,
      lastStatusCode: row.last_status_code,
      successCount: row.success_count,
      failureCount: row.failure_count,
      createdAt: row.created_at,
      createdByName: row.created_by_name
    }));
    
    res.json({ webhooks });
  } catch (err: any) {
    logger.error({ err, projectId }, 'Failed to list rotation webhooks');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/rotation-webhooks - Create webhook
export const createRotationWebhook = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const webhookData = req.body;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can create webhooks.' });
    }
    
    // Validate URL
    try {
      new URL(webhookData.url);
    } catch {
      return res.status(400).json({ error: 'Invalid URL format.' });
    }
    
    const result = await query(
      `INSERT INTO rotation_webhooks 
       (project_id, secret_id, name, url, method, secret_header, events,
        payload_template, max_retries, enabled, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        projectId,
        webhookData.secretId || null,
        webhookData.name,
        webhookData.url,
        webhookData.method || 'POST',
        webhookData.secretHeader || null,
        webhookData.events || ['rotation.completed'],
        JSON.stringify(webhookData.payloadTemplate || {}),
        webhookData.maxRetries || 3,
        webhookData.enabled ?? true,
        req.user.id
      ]
    );
    
    logAudit(req.user.id, projectId, 'rotation_webhook_created', {
      webhookId: result.rows[0].id,
      name: webhookData.name,
      events: webhookData.events
    }, { waitForWrite: true });
    
    res.status(201).json({ webhook: result.rows[0] });
  } catch (err: any) {
    logger.error({ err, projectId }, 'Failed to create rotation webhook');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /projects/:projectId/rotation-webhooks/:webhookId - Delete webhook
export const deleteRotationWebhook = async (req: any, res: Response) => {
  const { projectId, webhookId } = req.params;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can delete webhooks.' });
    }
    
    const result = await query(
      'DELETE FROM rotation_webhooks WHERE id = $1 AND project_id = $2 RETURNING id',
      [webhookId, projectId]
    );
    
    if (!result.rows.length) {
      return res.status(404).json({ error: 'Webhook not found.' });
    }
    
    logAudit(req.user.id, projectId, 'rotation_webhook_deleted', { webhookId }, { waitForWrite: true });
    
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err, webhookId }, 'Failed to delete rotation webhook');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Approval Workflow Endpoints
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-approvals - List pending approvals
export const listPendingApprovals = async (req: any, res: Response) => {
  const { projectId } = req.params;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    const result = await query(
      `SELECT 
        a.*,
        h.rotation_type,
        h.trigger_reason,
        h.old_version,
        h.new_version,
        s.key as secret_key,
        s.environment,
        requester.name as requested_by_name
      FROM rotation_approvals a
      JOIN secret_rotation_history h ON a.rotation_history_id = h.id
      LEFT JOIN secrets s ON h.secret_id = s.id
      LEFT JOIN users requester ON a.requested_by = requester.id
      WHERE h.project_id = $1 AND a.status = 'pending'
      ORDER BY a.requested_at DESC`,
      [projectId]
    );
    
    const approvals = result.rows.map(row => ({
      id: row.id,
      rotationHistoryId: row.rotation_history_id,
      rotationType: row.rotation_type,
      triggerReason: row.trigger_reason,
      secretKey: row.secret_key,
      environment: row.environment,
      oldVersion: row.old_version,
      newVersion: row.new_version,
      requestedBy: row.requested_by,
      requestedByName: row.requested_by_name,
      requestedAt: row.requested_at,
      expiresAt: row.expires_at,
      comments: row.comments
    }));
    
    res.json({ approvals });
  } catch (err: any) {
    logger.error({ err, projectId }, 'Failed to list pending approvals');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/rotation-approvals/:approvalId/approve - Approve rotation
export const approveRotationRequest = async (req: any, res: Response) => {
  const { projectId, approvalId } = req.params;
  const { comments } = req.body || {};
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can approve rotations.' });
    }
    
    // Get the rotation history ID from approval
    const approvalResult = await query(
      `SELECT a.rotation_history_id, h.project_id
       FROM rotation_approvals a
       JOIN secret_rotation_history h ON a.rotation_history_id = h.id
       WHERE a.id = $1 AND h.project_id = $2 AND a.status = 'pending'`,
      [approvalId, projectId]
    );
    
    if (!approvalResult.rows.length) {
      return res.status(404).json({ error: 'Approval request not found or already processed.' });
    }
    
    const rotationId = approvalResult.rows[0].rotation_history_id;
    
    await approveRotation(rotationId, req.user.id, comments);
    
    res.json({ success: true, message: 'Rotation approved and queued.' });
  } catch (err: any) {
    logger.error({ err, approvalId }, 'Failed to approve rotation');
    res.status(500).json({ error: err.message || 'Internal server error.' });
  }
};

// POST /projects/:projectId/rotation-approvals/:approvalId/reject - Reject rotation
export const rejectRotationRequest = async (req: any, res: Response) => {
  const { projectId, approvalId } = req.params;
  const { reason } = req.body || {};
  
  if (!reason) {
    return res.status(400).json({ error: 'Rejection reason is required.' });
  }
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!isOwnerOrAdmin(projectId, req.user.id, req.user.role, project)) {
      return res.status(403).json({ error: 'Only project owners and admins can reject rotations.' });
    }
    
    // Get the rotation history ID from approval
    const approvalResult = await query(
      `SELECT a.rotation_history_id, h.project_id
       FROM rotation_approvals a
       JOIN secret_rotation_history h ON a.rotation_history_id = h.id
       WHERE a.id = $1 AND h.project_id = $2 AND a.status = 'pending'`,
      [approvalId, projectId]
    );
    
    if (!approvalResult.rows.length) {
      return res.status(404).json({ error: 'Approval request not found or already processed.' });
    }
    
    const rotationId = approvalResult.rows[0].rotation_history_id;
    
    await rejectRotation(rotationId, req.user.id, reason);
    
    res.json({ success: true, message: 'Rotation rejected.' });
  } catch (err: any) {
    logger.error({ err, approvalId }, 'Failed to reject rotation');
    res.status(500).json({ error: err.message || 'Internal server error.' });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard/Status Endpoints
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-status - Get rotation status summary
export const getRotationStatus = async (req: any, res: Response) => {
  const { projectId } = req.params;
  
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role);
    if (!project) {
      return res.status(403).json({ error: 'Access denied.' });
    }
    
    // Get stats from view
    const statsResult = await query(
      'SELECT * FROM v_project_rotation_stats WHERE project_id = $1',
      [projectId]
    );
    
    // Get overdue secrets
    const overdueResult = await query(
      `SELECT 
        s.id, s.key, s.environment, s.last_rotated_at, s.next_scheduled_rotation
      FROM secrets s
      JOIN secret_rotation_policies p ON s.rotation_policy_id = p.id
      WHERE s.project_id = $1 
        AND s.auto_rotate_enabled = true 
        AND p.enabled = true
        AND s.next_scheduled_rotation <= now()
      ORDER BY s.next_scheduled_rotation ASC
      LIMIT 10`,
      [projectId]
    );
    
    // Get upcoming rotations (next 7 days)
    const upcomingResult = await query(
      `SELECT 
        s.id, s.key, s.environment, s.next_scheduled_rotation
      FROM secrets s
      JOIN secret_rotation_policies p ON s.rotation_policy_id = p.id
      WHERE s.project_id = $1 
        AND s.auto_rotate_enabled = true 
        AND p.enabled = true
        AND s.next_scheduled_rotation > now()
        AND s.next_scheduled_rotation <= now() + interval '7 days'
      ORDER BY s.next_scheduled_rotation ASC
      LIMIT 10`,
      [projectId]
    );
    
    const stats = statsResult.rows[0] || {};
    
    res.json({
      stats: {
        totalSecrets: stats.total_secrets || 0,
        autoRotatedSecrets: stats.auto_rotated_secrets || 0,
        overdueRotations: stats.overdue_rotations || 0,
        activePolicies: stats.active_policies || 0,
        totalRotations30d: stats.total_rotations_30d || 0,
        lastRotationAt: stats.last_rotation_at
      },
      overdue: overdueResult.rows.map(row => ({
        id: row.id,
        key: row.key,
        environment: row.environment,
        lastRotatedAt: row.last_rotated_at,
        nextScheduledRotation: row.next_scheduled_rotation
      })),
      upcoming: upcomingResult.rows.map(row => ({
        id: row.id,
        key: row.key,
        environment: row.environment,
        nextScheduledRotation: row.next_scheduled_rotation
      }))
    });
  } catch (err: any) {
    logger.error({ err, projectId }, 'Failed to get rotation status');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

export default {
  listRotationPolicies,
  createRotationPolicy,
  getRotationPolicy,
  updateRotationPolicy,
  deleteRotationPolicy,
  rotateSingleSecret,
  bulkRotate,
  rollbackSecretVersion,
  listRotationHistory,
  listSecretVersions,
  listRotationWebhooks,
  createRotationWebhook,
  deleteRotationWebhook,
  listPendingApprovals,
  approveRotationRequest,
  rejectRotationRequest,
  getRotationStatus
};
