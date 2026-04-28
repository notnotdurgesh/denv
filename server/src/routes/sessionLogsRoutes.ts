import { Router } from 'express';
import { 
  listSessionLogs, 
  getSessionStats, 
  listActiveSessions,
  terminateSession,
  listMySessions
} from '../controllers/sessionLogsController';
import { requireAuth, requireOrgAdmin } from '../middleware/authMiddleware';
import { runAllCleanupJobs } from '../jobs/sessionLogsCleanup';
import logger from '../utils/logger';
import type { Response } from 'express';

const router = Router();

// Session logs for admins (require org admin or platform admin)
router.get('/', requireAuth, requireOrgAdmin, listSessionLogs);
router.get('/stats', requireAuth, requireOrgAdmin, getSessionStats);

// Active session monitoring (require org admin or platform admin)
router.get('/active', requireAuth, requireOrgAdmin, listActiveSessions);

// Terminate a specific session (require org admin or platform admin)
router.post('/:sessionId/terminate', requireAuth, requireOrgAdmin, terminateSession);

// Manual cleanup trigger (platform admin only)
router.post('/cleanup/run', requireAuth, async (req: any, res: Response) => {
  if (!req.user?.is_platform_admin) {
    return res.status(403).json({ error: 'Platform admin access required.' });
  }
  
  try {
    const result = await runAllCleanupJobs();
    res.json({ 
      success: true, 
      message: 'Cleanup jobs completed',
      result 
    });
  } catch (err: any) {
    logger.error({ err, userId: req.user?.id }, 'Manual cleanup job failed');
    res.status(500).json({ error: 'Cleanup job failed.' });
  }
});

// Current user's own sessions (any authenticated user)
router.get('/my-sessions', requireAuth, listMySessions);

export default router;
