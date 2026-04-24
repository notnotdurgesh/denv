import { Router } from 'express';
import { listMyAssets, getAsset, issueAsset, revokeAsset, listUserAssets } from '../controllers/userAssetController';
import { requireAuth, requireAdmin } from '../middleware/authMiddleware';

const router = Router();

router.get('/', requireAuth, listMyAssets);
// MED-02 FIX: Register specific paths BEFORE parameterized /:id routes.
// Express matches in registration order; GET /user-assets/user/some-uuid would
// resolve to /:id with id="user" if the specific route is registered after.
router.get('/user/:id', requireAuth, requireAdmin, listUserAssets);
router.get('/:id', requireAuth, getAsset);
router.post('/', requireAuth, issueAsset);
router.delete('/:id', requireAuth, revokeAsset);

export default router;
