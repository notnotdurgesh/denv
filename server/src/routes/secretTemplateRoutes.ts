import { Router } from 'express';
import { 
  listSecretTemplates, 
  createSecretTemplate, 
  deleteSecretTemplate 
} from '../controllers/secretTemplateController';
import { requireAuth } from '../middleware/authMiddleware';

const router = Router({ mergeParams: true });

router.get('/', requireAuth, listSecretTemplates);
router.post('/', requireAuth, createSecretTemplate);
router.delete('/:id', requireAuth, deleteSecretTemplate);

export default router;
