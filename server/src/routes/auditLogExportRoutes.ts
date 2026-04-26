import { Router } from 'express';
import { 
  exportAuditLogs,
  getAuditLogActions
} from '../controllers/auditLogExportController';
import { requireAuth } from '../middleware/authMiddleware';

const router = Router({ mergeParams: true });

// Export audit logs in various formats (json, csv, syslog, cef)
router.get('/export', requireAuth, exportAuditLogs);

// Get available action types for filtering
router.get('/export/actions', requireAuth, getAuditLogActions);

export default router;
