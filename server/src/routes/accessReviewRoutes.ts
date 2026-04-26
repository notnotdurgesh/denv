import { Router } from 'express';
import { 
  listAccessReviews,
  createAccessReview,
  getAccessReview,
  completeAccessReview,
  revokeJustInTimeAccess
} from '../controllers/accessReviewController';
import { requireAuth } from '../middleware/authMiddleware';

const router = Router({ mergeParams: true });

// List all access reviews for a project
router.get('/', requireAuth, listAccessReviews);

// Create a new access review (certification campaign)
router.post('/', requireAuth, createAccessReview);

// Get specific access review details
router.get('/:id', requireAuth, getAccessReview);

// Complete an access review
router.post('/:id/complete', requireAuth, completeAccessReview);

// Revoke just-in-time access during review
router.post('/:id/revoke/:requestId', requireAuth, revokeJustInTimeAccess);

export default router;
