/**
 * Invitation Controller
 * Handles team invitation emails with user existence checks
 */

import type { Request, Response } from 'express';
import { query, logAudit } from '../db/db';
import logger from '../utils/logger';
import {
  sendEmail,
  getTeamInvitationTemplate,
  getSignUpInvitationTemplate,
  checkUserExists,
} from '../services/emailService';
import { randomBytes } from 'crypto';

/**
 * Send team invitation email
 * POST /invitations/send
 */
export async function sendInvitation(req: Request, res: Response) {
  try {
    const { email, orgId, orgName, role = 'member', message = '' } = req.body;
    const userId = (req as any).user.id;
    const userName = (req as any).user.name;

    if (!email || !orgId || !orgName) {
      return res.status(400).json({
        error: 'Missing required fields: email, orgId, orgName',
      });
    }
    
    // RBAC: Check if user is admin/owner of the org
    const membership = await query(
      `SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, userId]
    );
    
    const isAdminOrOwner = membership.rows.length > 0 && 
      (membership.rows[0].role === 'admin' || membership.rows[0].role === 'owner');
    
    if (!isAdminOrOwner && !(req as any).user.is_platform_admin) {
      return res.status(403).json({
        error: 'Access denied',
        message: 'Only organization administrators can invite team members'
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({
        error: 'Invalid email format',
      });
    }

    const userExists = await checkUserExists(email);
    const token = randomBytes(32).toString('hex');

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);

    const inviteUrl = `${process.env.CORS_ORIGIN || 'http://localhost:5173'}/invite?token=${token}`;

    if (userExists) {
      const inviteResult = await query(
        `INSERT INTO invitations (org_id, invited_by, invited_email, role, message, token, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [orgId, userId, email, role, message, token, expiresAt]
      );

      const invitationId = inviteResult.rows[0].id;
      const template = getTeamInvitationTemplate(userName, orgName, inviteUrl, message);
      const result = await sendEmail(
        userId,
        email,
        'team_invitation',
        template,
        { orgId, orgName, inviterId: userId, invitationId }
      );

      if (result.success) {
        logAudit(userId, orgId, 'invitation_send', { invitationId, email, role, userExists: true });
        logger.info({ inviterId: userId, toEmail: email, orgId, invitationId }, 'Team invitation sent');
        return res.json({
          success: true,
          message: 'Invitation sent successfully',
          userExists: true,
          invitationId,
          logId: result.logId,
        });
      } else {
        logger.error({ inviterId: userId, toEmail: email, error: result.error }, 'Failed to send invitation');
        return res.status(500).json({
          error: 'Failed to send invitation',
          details: result.error,
        });
      }
    } else {
      const inviteResult = await query(
        `INSERT INTO invitations (org_id, invited_by, invited_email, role, message, token, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [orgId, userId, email, role, message, token, expiresAt]
      );

      const invitationId = inviteResult.rows[0].id;
      const signUpUrl = `${process.env.CORS_ORIGIN || 'http://localhost:5173'}/register?invite_token=${token}`;
      const template = getSignUpInvitationTemplate(userName, orgName, signUpUrl, message);
      const result = await sendEmail(
        userId,
        email,
        'signup_invitation',
        template,
        { orgId, orgName, inviterId: userId, invitationId }
      );

      if (result.success) {
        logAudit(userId, orgId, 'invitation_send', { invitationId, email, role, userExists: false });
        logger.info({ inviterId: userId, toEmail: email, orgId, invitationId }, 'Sign-up invitation sent');
        return res.json({
          success: true,
          message: 'Invitation sent successfully',
          userExists: false,
          invitationId,
          logId: result.logId,
        });
      } else {
        logger.error({ inviterId: userId, toEmail: email, error: result.error }, 'Failed to send sign-up invitation');
        return res.status(500).json({
          error: 'Failed to send invitation',
          details: result.error,
        });
      }
    }
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in sendInvitation');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Check if user exists on platform
 * GET /invitations/check-user?email=...
 */
export async function checkUserExistsEndpoint(req: Request, res: Response) {
  try {
    const { email } = req.query;

    if (!email || typeof email !== 'string') {
      return res.status(400).json({
        error: 'Email query parameter is required',
      });
    }

    const exists = await checkUserExists(email);

    return res.json({
      exists,
      email,
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in checkUserExistsEndpoint');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Get invitation history for current user
 * GET /invitations/history
 */
export async function getInvitationHistory(req: Request, res: Response) {
  try {
    const userId = (req as any).user.id;
    const limit = parseInt(req.query.limit as string) || 50;

    const result = await query(
      `SELECT id, to_email, subject, template, status, error_message, metadata, created_at, sent_at
       FROM email_logs
       WHERE sent_by = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [userId, limit]
    );

    return res.json({
      invitations: result.rows,
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in getInvitationHistory');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Get pending invitations for current user
 * GET /invitations/pending
 */
export async function getPendingInvitations(req: Request, res: Response) {
  try {
    const userId = (req as any).user.id;
    const userEmail = (req as any).user.email;

    const result = await query(
      `SELECT i.id, i.org_id, i.invited_by, i.invited_email, i.role, i.token, i.expires_at, i.created_at,
              o.name as org_name, u.name as inviter_name
       FROM invitations i
       JOIN organizations o ON i.org_id = o.id
       JOIN users u ON i.invited_by = u.id
       WHERE i.invited_email = $1 AND i.status = 'pending' AND i.expires_at > now()
       ORDER BY i.created_at DESC`,
      [userEmail]
    );

    return res.json({
      invitations: result.rows,
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in getPendingInvitations');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Get pending invitations for an organization
 * GET /invitations/org/:orgId
 */
export async function getOrgInvitations(req: Request, res: Response) {
  try {
    const userId = (req as any).user.id;
    const orgId = req.params.orgId;

    // RBAC: Check if user is admin/owner of the org
    const memberCheck = await query(
      `SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2`,
      [orgId, userId]
    );
    
    const isAdminOrOwner = memberCheck.rows.length > 0 && 
      (memberCheck.rows[0].role === 'admin' || memberCheck.rows[0].role === 'owner');

    if (!isAdminOrOwner && !(req as any).user.is_platform_admin) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view invitations'
      });
    }

    const result = await query(
      `SELECT i.id, i.org_id, i.invited_by, i.invited_email, i.role, i.token, i.expires_at, i.created_at, i.status,
              o.name as org_name, inviter.name as inviter_name,
              EXISTS(SELECT 1 FROM users WHERE email = i.invited_email) as user_exists
       FROM invitations i
       JOIN organizations o ON i.org_id = o.id
       JOIN users inviter ON i.invited_by = inviter.id
       WHERE i.org_id = $1 AND i.status = 'pending' AND i.expires_at > now()
       ORDER BY i.created_at DESC`,
      [orgId]
    );

    return res.json({
      invitations: result.rows,
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in getOrgInvitations');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Cancel an invitation
 * POST /invitations/cancel
 */
export async function cancelInvitation(req: Request, res: Response) {
  try {
    const userId = (req as any).user.id;
    const { invitationId } = req.body;

    if (!invitationId) {
      return res.status(400).json({ error: 'invitationId is required' });
    }

    // Get invitation details and check permissions
    const inviteCheck = await query(
      `SELECT i.id, i.org_id, i.invited_by, i.invited_email, i.status, om.role as member_role
       FROM invitations i
       LEFT JOIN organization_members om ON i.org_id = om.org_id AND om.user_id = $1
       WHERE i.id = $2`,
      [userId, invitationId]
    );

    if (inviteCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Invitation not found' });
    }

    const invitation = inviteCheck.rows[0];

    // Only inviter, org admin/owner, or platform admin can cancel
    const canCancel = invitation.invited_by === userId ||
                      invitation.member_role === 'admin' ||
                      invitation.member_role === 'owner' ||
                      (req as any).user.is_platform_admin;

    if (!canCancel) {
      return res.status(403).json({ error: 'Not authorized to cancel this invitation' });
    }

    await query(
      `UPDATE invitations SET status = 'cancelled', cancelled_at = now() WHERE id = $1`,
      [invitationId]
    );

    logAudit(userId, invitation.org_id, 'invitation_cancel', { invitationId, invitedEmail: invitation.invited_email });
    logger.info({ userId, invitationId }, 'Invitation cancelled');

    return res.json({
      success: true,
      message: 'Invitation cancelled successfully',
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in cancelInvitation');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Accept invitation
 * POST /invitations/accept
 */
export async function acceptInvitation(req: Request, res: Response) {
  try {
    const { token } = req.body;
    const userId = (req as any).user.id;
    const userEmail = (req as any).user.email;

    if (!token) {
      return res.status(400).json({
        error: 'Token is required',
      });
    }

    const inviteResult = await query(
      `SELECT i.id, i.org_id, i.role, i.expires_at, o.name as org_name
       FROM invitations i
       JOIN organizations o ON i.org_id = o.id
       WHERE i.token = $1 AND i.invited_email = $2 AND i.status = 'pending' AND i.expires_at > now()
       FOR UPDATE`,
      [token, userEmail]
    );

    if (inviteResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Invalid or expired invitation',
      });
    }

    const invitation = inviteResult.rows[0];

    await query(
      `INSERT INTO organization_members (org_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [invitation.org_id, userId, invitation.role]
    );

    await query(
      `UPDATE invitations SET status = 'accepted', accepted_at = now() WHERE id = $1`,
      [invitation.id]
    );

    logAudit(userId, invitation.org_id, 'invitation_accept', { invitationId: invitation.id, role: invitation.role });
    logger.info({ userId, invitationId: invitation.id, orgId: invitation.org_id }, 'Invitation accepted');

    return res.json({
      success: true,
      message: 'Invitation accepted successfully',
      orgId: invitation.org_id,
      orgName: invitation.org_name,
      role: invitation.role,
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in acceptInvitation');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Accept invitation by token (for new users after registration)
 * POST /invitations/accept-by-token
 */
export async function acceptInvitationByToken(req: Request, res: Response) {
  try {
    const { token } = req.body;
    const userId = (req as any).user.id;
    const userEmail = (req as any).user.email;

    if (!token) {
      return res.status(400).json({
        error: 'Token is required',
      });
    }

    const inviteResult = await query(
      `SELECT i.id, i.org_id, i.role, i.expires_at, o.name as org_name
       FROM invitations i
       JOIN organizations o ON i.org_id = o.id
       WHERE i.token = $1 AND i.invited_email = $2 AND i.status = 'pending' AND i.expires_at > now()
       FOR UPDATE`,
      [token, userEmail]
    );

    if (inviteResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Invalid or expired invitation',
      });
    }

    const invitation = inviteResult.rows[0];

    await query(
      `INSERT INTO organization_members (org_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [invitation.org_id, userId, invitation.role]
    );

    await query(
      `UPDATE invitations SET status = 'accepted', accepted_at = now() WHERE id = $1`,
      [invitation.id]
    );

    logAudit(userId, invitation.org_id, 'invitation_accept', { invitationId: invitation.id, role: invitation.role, method: 'token' });
    logger.info({ userId, invitationId: invitation.id, orgId: invitation.org_id }, 'Invitation accepted by token');

    return res.json({
      success: true,
      message: 'Invitation accepted successfully',
      orgId: invitation.org_id,
      orgName: invitation.org_name,
      role: invitation.role,
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in acceptInvitationByToken');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}

/**
 * Decline invitation
 * POST /invitations/decline
 */
export async function declineInvitation(req: Request, res: Response) {
  try {
    const { token } = req.body;
    const userId = (req as any).user.id;
    const userEmail = (req as any).user.email;

    if (!token) {
      return res.status(400).json({
        error: 'Token is required',
      });
    }

    const inviteResult = await query(
      `SELECT i.id, i.org_id
       FROM invitations i
       WHERE i.token = $1 AND i.invited_email = $2 AND i.status = 'pending' AND i.expires_at > now()`,
      [token, userEmail]
    );

    if (inviteResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Invalid or expired invitation',
      });
    }

    const invitation = inviteResult.rows[0];

    await query(
      `UPDATE invitations SET status = 'declined', declined_at = now() WHERE id = $1`,
      [invitation.id]
    );

    logAudit(userId, invitation.org_id, 'invitation_decline', { invitationId: invitation.id });
    logger.info({ userId, invitationId: invitation.id, orgId: invitation.org_id }, 'Invitation declined');

    return res.json({
      success: true,
      message: 'Invitation declined successfully',
    });
  } catch (error: any) {
    logger.error({ error: error.message }, 'Error in declineInvitation');
    return res.status(500).json({
      error: 'Internal server error',
      details: error.message,
    });
  }
}