/**
 * Invitation Routes
 * Routes for team invitation functionality
 */

import { Router } from 'express';
import { requireAuth } from '../middleware/authMiddleware';
import { emailRateLimiter, emailRateLimitMiddleware } from '../middleware/rateLimitMiddleware';
import {
  sendInvitation,
  checkUserExistsEndpoint,
  getInvitationHistory,
  getPendingInvitations,
  getOrgInvitations,
  acceptInvitation,
  acceptInvitationByToken,
  declineInvitation,
  cancelInvitation,
} from '../controllers/invitationController';

const router = Router();

// All invitation routes require authentication
router.use(requireAuth);

/**
 * POST /invitations/send
 * Send team invitation email
 */
router.post('/send', emailRateLimiter, emailRateLimitMiddleware, sendInvitation);

/**
 * GET /invitations/check-user?email=...
 * Check if user exists on platform
 */
router.get('/check-user', checkUserExistsEndpoint);

/**
 * GET /invitations/history
 * Get invitation history for current user
 */
router.get('/history', getInvitationHistory);

/**
 * GET /invitations/pending
 * Get pending invitations for current user
 */
router.get('/pending', getPendingInvitations);

/**
 * GET /invitations/org/:orgId
 * Get pending invitations for an organization (for admins)
 */
router.get('/org/:orgId', getOrgInvitations);

/**
 * POST /invitations/cancel
 * Cancel an invitation
 */
router.post('/cancel', cancelInvitation);

/**
 * POST /invitations/accept
 * Accept an invitation
 */
router.post('/accept', acceptInvitation);

/**
 * POST /invitations/accept-by-token
 * Accept an invitation by token (for new users after registration)
 */
router.post('/accept-by-token', acceptInvitationByToken);

/**
 * POST /invitations/decline
 * Decline an invitation
 */
router.post('/decline', declineInvitation);

export default router;
