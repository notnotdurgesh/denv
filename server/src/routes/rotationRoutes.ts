/**
 * Secret Rotation Routes
 * 
 * Defines all API routes for secret rotation functionality.
 */

import { Router } from 'express';
import {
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
} from '../controllers/rotationController';
import { requireAuth } from '../middleware/authMiddleware';

const router = Router();

// Apply authentication to all routes
router.use(requireAuth);

// ─────────────────────────────────────────────────────────────────────────────
// Rotation Policies
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-policies - List all policies
router.get('/projects/:projectId/rotation-policies', listRotationPolicies);

// POST /projects/:projectId/rotation-policies - Create new policy
router.post('/projects/:projectId/rotation-policies', createRotationPolicy);

// GET /projects/:projectId/rotation-policies/:policyId - Get single policy
router.get('/projects/:projectId/rotation-policies/:policyId', getRotationPolicy);

// PATCH /projects/:projectId/rotation-policies/:policyId - Update policy
router.patch('/projects/:projectId/rotation-policies/:policyId', updateRotationPolicy);

// DELETE /projects/:projectId/rotation-policies/:policyId - Delete policy
router.delete('/projects/:projectId/rotation-policies/:policyId', deleteRotationPolicy);

// ─────────────────────────────────────────────────────────────────────────────
// Rotation Execution
// ─────────────────────────────────────────────────────────────────────────────

// POST /projects/:projectId/secrets/:secretId/rotate - Rotate a single secret
router.post('/projects/:projectId/secrets/:secretId/rotate', rotateSingleSecret);

// POST /projects/:projectId/secrets/rotate - Bulk rotate secrets
router.post('/projects/:projectId/secrets/rotate', bulkRotate);

// POST /projects/:projectId/secrets/:secretId/rollback - Rollback to previous version
router.post('/projects/:projectId/secrets/:secretId/rollback', rollbackSecretVersion);

// ─────────────────────────────────────────────────────────────────────────────
// Rotation History & Versions
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-history - List rotation history
router.get('/projects/:projectId/rotation-history', listRotationHistory);

// GET /projects/:projectId/secrets/:secretId/versions - List secret versions
router.get('/projects/:projectId/secrets/:secretId/versions', listSecretVersions);

// ─────────────────────────────────────────────────────────────────────────────
// Webhook Management
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-webhooks - List webhooks
router.get('/projects/:projectId/rotation-webhooks', listRotationWebhooks);

// POST /projects/:projectId/rotation-webhooks - Create webhook
router.post('/projects/:projectId/rotation-webhooks', createRotationWebhook);

// DELETE /projects/:projectId/rotation-webhooks/:webhookId - Delete webhook
router.delete('/projects/:projectId/rotation-webhooks/:webhookId', deleteRotationWebhook);

// ─────────────────────────────────────────────────────────────────────────────
// Approval Workflows
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-approvals - List pending approvals
router.get('/projects/:projectId/rotation-approvals', listPendingApprovals);

// POST /projects/:projectId/rotation-approvals/:approvalId/approve - Approve rotation
router.post('/projects/:projectId/rotation-approvals/:approvalId/approve', approveRotationRequest);

// POST /projects/:projectId/rotation-approvals/:approvalId/reject - Reject rotation
router.post('/projects/:projectId/rotation-approvals/:approvalId/reject', rejectRotationRequest);

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard/Status
// ─────────────────────────────────────────────────────────────────────────────

// GET /projects/:projectId/rotation-status - Get rotation status summary
router.get('/projects/:projectId/rotation-status', getRotationStatus);

export default router;
