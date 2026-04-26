import type { Response } from 'express';
import { query, logAudit } from '../db/db';
import logger from '../utils/logger';

// Allowlist of safe webhook URL schemes — validated at add-time, not just at fire-time.
// Prevents storage of known-bad URLs and provides an early rejection signal.
function isValidWebhookUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  // Only HTTPS in production; both HTTP and HTTPS allowed in dev/staging
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  // Block private/internal destinations at storage time
  const hostname = parsed.hostname;
  const PRIVATE = [
    /^localhost$/i,
    /^127\./,
    /^10\./,
    /^172\.(1[6-9]|2\d|3[01])\./,
    /^192\.168\./,
    /^::1$/,
    /^169\.254\./,
  ];
  if (PRIVATE.some(p => p.test(hostname))) {
    return false;
  }
  return true;
}

// POST /projects/:projectId/webhooks
export const addWebhook = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { url } = req.body;

  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'url is required.' });
  }

  // Validate URL at registration time — reject unsafe destinations immediately.
  if (!isValidWebhookUrl(url)) {
    logger.warn({ userId: req.user?.id, projectId, url }, 'Webhook add rejected: unsafe or invalid URL');
    return res.status(400).json({ error: 'Invalid webhook URL. Must be a valid HTTPS URL pointing to a public host.' });
  }

  try {
    // Ownership check: Admin or Project Creator
    const projectCheck = await query('SELECT created_by FROM projects WHERE id = $1', [projectId]);
    if (!projectCheck.rows.length) return res.status(404).json({ error: 'Project not found.' });
    if (!req.user.is_platform_admin && projectCheck.rows[0].created_by !== req.user.id) {
      logger.warn({ userId: req.user?.id, projectId }, 'Webhook add denied: insufficient permissions');
      return res.status(403).json({ error: 'Only project owners or admins can manage webhooks.' });
    }

    const result = await query(
      `INSERT INTO webhooks (project_id, url) VALUES ($1, $2) RETURNING id`,
      [projectId, url]
    );

    logAudit(req.user.id, projectId, 'webhook_add', { webhookId: result.rows[0].id, url });
    logger.info({ userId: req.user?.id, projectId, webhookId: result.rows[0].id }, 'Webhook added');
    res.json({ success: true, webhookId: result.rows[0].id });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, userId: req.user?.id }, 'Add webhook failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
