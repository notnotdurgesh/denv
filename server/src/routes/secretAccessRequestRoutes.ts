import { Router } from 'express';
import { 
  listSecretAccessRequests,
  createSecretAccessRequest,
  approveSecretAccessRequest,
  denySecretAccessRequest,
  cancelSecretAccessRequest
} from '../controllers/secretAccessRequestController';
import { requireAuth } from '../middleware/authMiddleware';
import { secretApprovalRateLimiter } from '../middleware/rateLimitMiddleware';

const router = Router({ mergeParams: true });

// List requests (for project members to see their own, admins see all)
router.get('/', requireAuth, listSecretAccessRequests);

// Create a new access request
router.post('/', requireAuth, createSecretAccessRequest);

// Approve a request (owner/admin only)
router.post('/:id/approve', requireAuth, secretApprovalRateLimiter, approveSecretAccessRequest);

// Deny a request (owner/admin only)
router.post('/:id/deny', requireAuth, secretApprovalRateLimiter, denySecretAccessRequest);

// Cancel own request
router.delete('/:id', requireAuth, cancelSecretAccessRequest);

export default router;
