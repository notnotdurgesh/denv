import { Router } from 'express';
import { 
  listIPAllowlist, 
  addIPToAllowlist, 
  removeIPFromAllowlist 
} from '../controllers/ipAllowlistController';
import { requireAuth } from '../middleware/authMiddleware';
import { ipAllowlistRateLimiter } from '../middleware/rateLimitMiddleware';

const router = Router({ mergeParams: true });

router.get('/', requireAuth, listIPAllowlist);
router.post('/', requireAuth, ipAllowlistRateLimiter, addIPToAllowlist);
router.delete('/:id', requireAuth, ipAllowlistRateLimiter, removeIPFromAllowlist);

export default router;
