import { Router } from 'express';
import {
  listProjects, createProject, getProject, deleteProject, updateProject,
  addMember, removeMember, getProjectByKey
} from '../controllers/projectController';
import { requireAuth, requireAdmin } from '../middleware/authMiddleware';
import { addWebhook } from '../controllers/webhookController';
import secretRoutes from './secretRoutes';

const router = Router({ mergeParams: true });

// Org-scoped
router.get('/', requireAuth, listProjects);
router.post('/', requireAuth, createProject);

// Project-scoped (standalone, used by /projects/:id paths in app.ts)
router.get('/by-key/:projectKey', requireAuth, getProjectByKey);
router.get('/:id', requireAuth, getProject);
router.get('/:id/members', requireAuth, getProject);  // CLI uses this; reuses getProject which returns { project, members }
router.put('/:id', requireAuth, updateProject);
router.delete('/:id', requireAuth, deleteProject);
router.post('/:id/members', requireAuth, addMember);
router.delete('/:id/members/:userId', requireAuth, removeMember);
router.post('/:id/webhooks', requireAuth, addWebhook);


// Nest secrets under projects
router.use('/:projectId/secrets', secretRoutes);

export default router;
