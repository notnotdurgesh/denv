import { query } from '../db/db';
import { logAudit } from '../db/db';
import logger from '../utils/logger';
import type { Response } from 'express';

// Request expiration time (default 24 hours)
const REQUEST_EXPIRY_HOURS = 24;

// GET /projects/:projectId/secret-requests - List access requests for a project
export const listSecretAccessRequests = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { status } = req.query;

  try {
    // Verify user has access to the project
    const projectCheck = await query(
      `SELECT p.id, p.created_by FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
       WHERE p.id = $1 AND (p.created_by = $2 OR pm.user_id = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin || req.user.role === 'admin']
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    const isOwner = projectCheck.rows[0].created_by === req.user.id;
    const isAdmin = req.user.is_platform_admin || req.user.role === 'admin';

    // Build query based on user role
    let sql = `
      SELECT r.id, r.secret_id, r.requester_id, r.approver_id, r.status, r.reason,
             r.environment, r.branch, r.requested_at, r.reviewed_at, r.expires_at,
             s.key as secret_key,
             u.name as requester_name, u.email as requester_email
      FROM secret_access_requests r
      LEFT JOIN secrets s ON r.secret_id = s.id
      LEFT JOIN users u ON r.requester_id = u.id
      WHERE r.project_id = $1
    `;
    const params: any[] = [projectId];

    // Non-admin users can only see their own requests
    if (!isOwner && !isAdmin) {
      sql += ` AND r.requester_id = $2`;
      params.push(req.user.id);
    } else if (status) {
      sql += ` AND r.status = $2`;
      params.push(status);
    }

    sql += ` ORDER BY r.requested_at DESC LIMIT 50`;

    const result = await query(sql, params);

    res.json({ requests: result.rows });
  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to list secret access requests');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secret-requests - Create a new access request
export const createSecretAccessRequest = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { secret_id, environment, branch, reason } = req.body;

  if (!environment) {
    return res.status(400).json({ error: 'environment is required.' });
  }

  try {
    // Verify user has access to the project (must be a member)
    const projectCheck = await query(
      `SELECT p.id FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
       WHERE p.id = $1 AND (p.created_by = $2 OR pm.user_id = $2)`,
      [projectId, req.user.id]
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    // Verify secret exists if provided
    if (secret_id) {
      const secretCheck = await query(
        'SELECT id, key FROM secrets WHERE id = $1 AND project_id = $2',
        [secret_id, projectId]
      );
      if (!secretCheck.rows.length) {
        return res.status(404).json({ error: 'Secret not found.' });
      }
    }

    // Check for existing pending request
    const existing = await query(
      `SELECT id FROM secret_access_requests 
       WHERE project_id = $1 AND requester_id = $2 AND status = 'pending'`,
      [projectId, req.user.id]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'You already have a pending request.' });
    }

    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + REQUEST_EXPIRY_HOURS);

    const result = await query(
      `INSERT INTO secret_access_requests 
       (project_id, secret_id, requester_id, environment, branch, reason, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, secret_id, requester_id, status, environment, branch, reason, requested_at, expires_at`,
      [projectId, secret_id || null, req.user.id, environment, branch || null, reason || null, expiresAt]
    );

    logAudit(req.user.id, projectId, 'secret_access_request', { 
      secret_id, 
      environment, 
      branch,
      request_id: result.rows[0].id 
    });

    logger.info({ userId: req.user.id, projectId, secret_id, environment, branch }, 'Secret access request created');

    res.status(201).json({ request: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to create secret access request');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secret-requests/:id/approve - Approve an access request with optional just-in-time access
export const approveSecretAccessRequest = async (req: any, res: Response) => {
  const { projectId, id } = req.params;
  const { reason, accessDuration, grantSecretAccess } = req.body;

  // Just-in-time access duration options (in minutes)
  const JIT_ACCESS_OPTIONS: Record<string, number> = {
    '15m': 15,
    '1h': 60,
    '4h': 240,
    '8h': 480,
    '24h': 1440,
    '7d': 10080,
    'permanent': 0 // 0 means no expiration
  };

  try {
    // Verify user has access (owner or admin)
    const projectCheck = await query(
      `SELECT p.id, p.created_by FROM projects p
       WHERE p.id = $1 AND (p.created_by = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin || req.user.role === 'admin']
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    const isOwner = projectCheck.rows[0].created_by === req.user.id;
    const isAdmin = req.user.is_platform_admin || req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Only project owners or admins can approve requests.' });
    }

    // Get the request
    const request = await query(
      `SELECT id, status, requester_id, secret_id, environment FROM secret_access_requests 
       WHERE id = $1 AND project_id = $2`,
      [id, projectId]
    );
    if (!request.rows.length) {
      return res.status(404).json({ error: 'Request not found.' });
    }

    if (request.rows[0].status !== 'pending') {
      return res.status(400).json({ error: `Request is already ${request.rows[0].status}.` });
    }

    // Check if request has expired
    const now = new Date();
    const requestData = await query('SELECT expires_at FROM secret_access_requests WHERE id = $1', [id]);
    if (requestData.rows[0].expires_at && new Date(requestData.rows[0].expires_at) < now) {
      await query(`UPDATE secret_access_requests SET status = 'expired', reviewed_at = $1 WHERE id = $2`, [now, id]);
      return res.status(400).json({ error: 'Request has expired.' });
    }

    // Calculate just-in-time access expiration if requested
    let accessExpiresAt: Date | null = null;
    if (grantSecretAccess && accessDuration && JIT_ACCESS_OPTIONS[accessDuration] !== undefined) {
      const durationMinutes = JIT_ACCESS_OPTIONS[accessDuration];
      if (durationMinutes > 0) {
        accessExpiresAt = new Date(now.getTime() + durationMinutes * 60 * 1000);
      }
    }

    const result = await query(
      `UPDATE secret_access_requests 
       SET status = 'approved', approver_id = $1, reason = $2, reviewed_at = $3, access_expires_at = $4
       WHERE id = $5 AND project_id = $6
       RETURNING id, status, approver_id, reviewed_at, access_expires_at`,
      [req.user.id, reason || null, now, accessExpiresAt, id, projectId]
    );

    // If just-in-time access is granted, create a temporary project member entry
    if (grantSecretAccess && accessExpiresAt) {
      const requesterId = request.rows[0].requester_id;
      const environment = request.rows[0].environment;
      
      // Add requester to project with temporary access
      await query(
        `INSERT INTO project_members (project_id, user_id, environments, expires_at)
         VALUES ($1, $2, ARRAY[$3], $4)
         ON CONFLICT (project_id, user_id) DO UPDATE SET 
           environments = EXCLUDED.environments,
           expires_at = EXCLUDED.expires_at`,
        [projectId, requesterId, environment, accessExpiresAt]
      );
      
      logger.info({ userId: req.user.id, projectId, requestId: id, requesterId, accessExpiresAt }, 'Just-in-time access granted');
    }

    logAudit(req.user.id, projectId, 'secret_access_approve', { 
      request_id: id,
      requester_id: request.rows[0].requester_id,
      justInTimeAccess: !!accessExpiresAt,
      accessExpiresAt
    });

    logger.info({ userId: req.user.id, projectId, requestId: id, accessExpiresAt }, 'Secret access request approved');

    res.json({ 
      request: result.rows[0],
      justInTimeAccess: !!accessExpiresAt,
      accessExpiresAt
    });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id }, 'Failed to approve secret access request');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secret-requests/:id/deny - Deny an access request
export const denySecretAccessRequest = async (req: any, res: Response) => {
  const { projectId, id } = req.params;
  const { reason } = req.body;

  try {
    // Verify user has access (owner or admin)
    const projectCheck = await query(
      `SELECT p.id, p.created_by FROM projects p
       WHERE p.id = $1 AND (p.created_by = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin || req.user.role === 'admin']
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    const isOwner = projectCheck.rows[0].created_by === req.user.id;
    const isAdmin = req.user.is_platform_admin || req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Only project owners or admins can deny requests.' });
    }

    // Get the request
    const request = await query(
      `SELECT id, status, requester_id FROM secret_access_requests 
       WHERE id = $1 AND project_id = $2`,
      [id, projectId]
    );
    if (!request.rows.length) {
      return res.status(404).json({ error: 'Request not found.' });
    }

    if (request.rows[0].status !== 'pending') {
      return res.status(400).json({ error: `Request is already ${request.rows[0].status}.` });
    }

    const now = new Date();
    const result = await query(
      `UPDATE secret_access_requests 
       SET status = 'denied', approver_id = $1, reason = $2, reviewed_at = $3
       WHERE id = $4 AND project_id = $5
       RETURNING id, status, approver_id, reviewed_at`,
      [req.user.id, reason || 'Denied by admin', now, id, projectId]
    );

    logAudit(req.user.id, projectId, 'secret_access_deny', { 
      request_id: id,
      requester_id: request.rows[0].requester_id,
      reason
    });

    logger.info({ userId: req.user.id, projectId, requestId: id, reason }, 'Secret access request denied');

    res.json({ request: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id }, 'Failed to deny secret access request');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /projects/:projectId/secret-requests/:id - Cancel own request
export const cancelSecretAccessRequest = async (req: any, res: Response) => {
  const { projectId, id } = req.params;

  try {
    // Verify user owns the request
    const request = await query(
      `SELECT id, requester_id, status FROM secret_access_requests 
       WHERE id = $1 AND project_id = $2`,
      [id, projectId]
    );
    if (!request.rows.length) {
      return res.status(404).json({ error: 'Request not found.' });
    }

    if (request.rows[0].requester_id !== req.user.id) {
      return res.status(403).json({ error: 'You can only cancel your own requests.' });
    }

    if (request.rows[0].status !== 'pending') {
      return res.status(400).json({ error: 'Can only cancel pending requests.' });
    }

    await query('DELETE FROM secret_access_requests WHERE id = $1 AND project_id = $2', [id, projectId]);

    logger.info({ userId: req.user.id, projectId, requestId: id }, 'Secret access request cancelled');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id }, 'Failed to cancel secret access request');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// Cleanup expired requests (can be called by a cron job)
export const cleanupExpiredRequests = async () => {
  try {
    const result = await query(
      `UPDATE secret_access_requests 
       SET status = 'expired' 
       WHERE status = 'pending' AND expires_at < now()
       RETURNING id`
    );
    if (result.rows.length > 0) {
      logger.info({ count: result.rows.length }, 'Expired secret access requests cleaned up');
    }
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to cleanup expired requests');
  }
};
