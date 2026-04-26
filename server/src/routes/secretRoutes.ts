import { Router } from 'express';
import { 
  listSecrets, 
  upsertSecret, 
  deleteSecret, 
  updateSecretVisibility,
  syncSecrets,
  pullSecrets,
  runSecrets,
  getSecretVersions,
  rollbackSecret,
  setSecretExpiration,
  getSecretAccessLogs,
  bulkUpsertSecrets
} from '../controllers/secretController';
import { requireAuth } from '../middleware/authMiddleware';
import { enforceIPAllowlist } from '../middleware/ipAllowlistMiddleware';
import { 
  secretUpsertRateLimiter, 
  secretDeleteRateLimiter,
  bulkOperationRateLimiter 
} from '../middleware/rateLimitMiddleware';

const router = Router({ mergeParams: true });

// Apply IP allowlist middleware to all secret routes
router.use(enforceIPAllowlist);

router.get('/pull', requireAuth, pullSecrets);
router.get('/run', requireAuth, runSecrets);
router.get('/', requireAuth, listSecrets);
router.post('/', requireAuth, secretUpsertRateLimiter, upsertSecret);
router.post('/bulk', requireAuth, bulkOperationRateLimiter, bulkUpsertSecrets);
router.post('/sync', requireAuth, secretUpsertRateLimiter, syncSecrets);
router.patch('/:secretId/visibility', requireAuth, secretUpsertRateLimiter, updateSecretVisibility);
router.delete('/:secretId', requireAuth, secretDeleteRateLimiter, deleteSecret);
router.get('/:secretId/versions', requireAuth, getSecretVersions);
router.post('/:secretId/rollback/:versionNumber', requireAuth, secretUpsertRateLimiter, rollbackSecret);
router.patch('/:secretId/expiration', requireAuth, secretUpsertRateLimiter, setSecretExpiration);
router.get('/:secretId/access-logs', requireAuth, getSecretAccessLogs);

export default router;
