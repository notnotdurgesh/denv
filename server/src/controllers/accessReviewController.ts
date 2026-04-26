import type { Response } from 'express';
import { query, logAudit } from '../db/db';
import logger from '../utils/logger';

// GET /projects/:projectId/access-reviews - List all access reviews for a project
export const listAccessReviews = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { status, reviewType } = req.query;

  try {
    // Verify user has access and check permissions
    const projectCheck = await query(
      `SELECT p.id, p.created_by, p.org_id FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
       WHERE p.id = $1 AND (p.created_by = $2 OR pm.user_id = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin]
    );
    
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }
    
    // Check if user is project owner, platform admin, or org admin/owner
    const isProjectOwner = projectCheck.rows[0].created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [projectCheck.rows[0].org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isProjectOwner && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only project owners, org admins, or platform admins can view access reviews.' });
    }

    let sql = `
      SELECT 
        sar.id, sar.requester_id, sar.secret_id, sar.environment, sar.branch,
        sar.status, sar.requested_at, sar.reviewed_at, sar.access_expires_at,
        u.name as requester_name, u.email as requester_email,
        s.key as secret_key
      FROM secret_access_requests sar
      JOIN users u ON u.id = sar.requester_id
      LEFT JOIN secrets s ON s.id = sar.secret_id
      WHERE sar.project_id = $1
    `;
    const params: any[] = [projectId];

    if (status) {
      sql += ` AND sar.status = $${params.length + 1}`;
      params.push(status);
    }

    if (reviewType === 'expiring') {
      sql += ` AND sar.access_expires_at IS NOT NULL AND sar.access_expires_at > now() AND sar.access_expires_at < now() + interval '7 days'`;
    } else if (reviewType === 'active') {
      sql += ` AND sar.status = 'approved'`;
    }

    sql += ` ORDER BY sar.requested_at DESC`;

    const result = await query(sql, params);

    res.json({ reviews: result.rows });
  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to list access reviews');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/access-reviews - Create a new access review (certification campaign)
export const createAccessReview = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { name, description, reviewType, environments, reviewerIds } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Review name is required.' });
  }

  try {
    // Verify user is project owner, admin, or org admin/owner
    const projectCheck = await query(
      `SELECT p.id, p.created_by, p.org_id FROM projects p WHERE p.id = $1`,
      [projectId]
    );

    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found.' });
    }

    // Check if user is project owner, platform admin, or org admin/owner
    const isProjectOwner = projectCheck.rows[0].created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [projectCheck.rows[0].org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isProjectOwner && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only project owners, org admins, or platform admins can create access reviews.' });
    }

    // Create the access review record
    const result = await query(
      `INSERT INTO access_reviews (project_id, name, description, review_type, environments, reviewer_ids, created_by, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       RETURNING *`,
      [projectId, name, description || null, reviewType || 'quarterly', environments || ['dev', 'staging', 'prod'], reviewerIds || [], req.user.id]
    );

    logAudit(req.user.id, projectId, 'access_review_create', { reviewId: result.rows[0].id, name, reviewType });
    logger.info({ userId: req.user.id, projectId, reviewId: result.rows[0].id }, 'Access review created');

    res.status(201).json({ review: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to create access review');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/access-reviews/:id - Get specific access review details
export const getAccessReview = async (req: any, res: Response) => {
  const { projectId, id } = req.params;

  try {
    const reviewCheck = await query(
      `SELECT ar.*, p.org_id FROM access_reviews ar
       JOIN projects p ON p.id = ar.project_id
       WHERE ar.id = $1 AND ar.project_id = $2`,
      [id, projectId]
    );

    if (!reviewCheck.rows.length) {
      return res.status(404).json({ error: 'Access review not found.' });
    }
    
    const review = reviewCheck.rows[0];
    
    // Check if user is review creator, project owner, platform admin, or org admin/owner
    const isCreator = review.created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [review.org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isCreator && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only the review creator, org admins, or platform admins can view access review details.' });
    }

    // Get pending access requests for this review period
    const pendingRequests = await query(
      `SELECT 
        sar.id, sar.requester_id, sar.secret_id, sar.environment, sar.status,
        sar.requested_at, sar.access_expires_at,
        u.name as requester_name, u.email as requester_email,
        s.key as secret_key
      FROM secret_access_requests sar
      JOIN users u ON u.id = sar.requester_id
      LEFT JOIN secrets s ON s.id = sar.secret_id
      WHERE sar.project_id = $1 AND sar.status = 'approved'
      ORDER BY sar.requested_at DESC
      LIMIT 100`,
      [projectId]
    );

    res.json({ 
      review: reviewCheck.rows[0],
      pendingAccess: pendingRequests.rows
    });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id }, 'Failed to get access review');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/access-reviews/:id/complete - Complete an access review
export const completeAccessReview = async (req: any, res: Response) => {
  const { projectId, id } = req.params;
  const { findings, recommendations } = req.body;

  try {
    const reviewCheck = await query(
      `SELECT ar.*, p.org_id FROM access_reviews ar
       JOIN projects p ON p.id = ar.project_id
       WHERE ar.id = $1 AND ar.project_id = $2`,
      [id, projectId]
    );

    if (!reviewCheck.rows.length) {
      return res.status(404).json({ error: 'Access review not found.' });
    }

    const review = reviewCheck.rows[0];
    
    // Check if user is review creator, project owner, platform admin, or org admin/owner
    const isCreator = review.created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [review.org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isCreator && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only the review creator, org admins, or platform admins can complete the review.' });
    }

    if (review.status !== 'pending') {
      return res.status(400).json({ error: 'Review is already completed.' });
    }

    const result = await query(
      `UPDATE access_reviews 
       SET status = 'completed', completed_at = now(), findings = $1, recommendations = $2, completed_by = $3
       WHERE id = $4 AND project_id = $5
       RETURNING *`,
      [findings || null, recommendations || null, req.user.id, id, projectId]
    );

    logAudit(req.user.id, projectId, 'access_review_complete', {
      review_id: id,
      review_name: review.name
    });

    logger.info({ userId: req.user.id, projectId, reviewId: id }, 'Access review completed');

    res.json({ review: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id }, 'Failed to complete access review');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/access-reviews/:id/revoke/:requestId - Revoke just-in-time access
export const revokeJustInTimeAccess = async (req: any, res: Response) => {
  const { projectId, id, requestId } = req.params;
  const { reason } = req.body;

  try {
    const reviewCheck = await query(
      `SELECT ar.*, p.org_id FROM access_reviews ar
       JOIN projects p ON p.id = ar.project_id
       WHERE ar.id = $1 AND ar.project_id = $2`,
      [id, projectId]
    );

    if (!reviewCheck.rows.length) {
      return res.status(404).json({ error: 'Access review not found.' });
    }

    const review = reviewCheck.rows[0];
    
    // Check if user is review creator, project owner, platform admin, or org admin/owner
    const isCreator = review.created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [review.org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isCreator && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only the review creator, org admins, or platform admins can revoke access.' });
    }

    // Get the access request
    const requestCheck = await query(
      `SELECT * FROM secret_access_requests WHERE id = $1 AND project_id = $2`,
      [requestId, projectId]
    );

    if (!requestCheck.rows.length) {
      return res.status(404).json({ error: 'Access request not found.' });
    }

    const accessRequest = requestCheck.rows[0];

    if (accessRequest.status !== 'approved' || !accessRequest.access_expires_at) {
      return res.status(400).json({ error: 'This request does not have active just-in-time access.' });
    }

    // Revoke by setting access_expires_at to now
    await query(
      `UPDATE secret_access_requests SET access_expires_at = now() WHERE id = $1`,
      [requestId]
    );

    // Remove from project members (expire their access)
    await query(
      `UPDATE project_members SET expires_at = now() 
       WHERE project_id = $1 AND user_id = $2 AND (expires_at IS NULL OR expires_at > now())`,
      [projectId, accessRequest.requester_id]
    );

    logAudit(req.user.id, projectId, 'jit_access_revoked', {
      request_id: requestId,
      reason: reason || 'Revoked during access review'
    });

    logger.info({ userId: req.user.id, projectId, requestId }, 'Just-in-time access revoked');

    res.json({ success: true, message: 'Access revoked successfully.' });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id, requestId }, 'Failed to revoke access');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
