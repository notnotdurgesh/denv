import { Router } from 'express';
import { listPresets, createPreset, deletePreset } from '../controllers/accessPresetController';
import { requireAuth, requireOrgAdmin } from '../middleware/authMiddleware';

const router = Router();

// All access preset routes require org admin/owner or platform admin
router.get('/', requireAuth, requireOrgAdmin, listPresets);
router.post('/', requireAuth, requireOrgAdmin, createPreset);
router.delete('/:id', requireAuth, requireOrgAdmin, deletePreset);

export default router;
