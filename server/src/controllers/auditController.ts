import type { Response } from 'express';
import { query } from '../db/db';
import logger from '../utils/logger';

// MAX_AUDIT_LIMIT: caps ?limit= to prevent full-table dumps via a single request.
const MAX_AUDIT_LIMIT = 500;

// Helper: Get user's admin orgs (where they are admin or owner)
async function getUserAdminOrgs(userId: string): Promise<string[]> {
  const result = await query(
    `SELECT org_id FROM organization_members WHERE user_id = $1 AND role IN ('admin', 'owner')`,
    [userId]
  );
  return result.rows.map(r => r.org_id);
}

// GET /audit-logs — Universal forensic stream with advanced filtering
// RBAC: Only org admins/owners can view audit logs for their org
// Server auto-determines org from user's admin memberships
export const listAuditLogs = async (req: any, res: Response) => {
  const { projectId, userId, action, search } = req.query;

  // Clamp limit to MAX_AUDIT_LIMIT; default 100. No uncapped dumps.
  const rawLimit = Number(req.query.limit ?? 100);
  const limit = Math.min(isNaN(rawLimit) || rawLimit <= 0 ? 100 : rawLimit, MAX_AUDIT_LIMIT);
  const rawOffset = Number(req.query.offset ?? 0);
  const offset = isNaN(rawOffset) || rawOffset < 0 ? 0 : rawOffset;

  try {
    // Get orgs where user is admin/owner
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    
    // Platform admins can view all logs, regular users must be org admins
    if (!req.user.is_platform_admin && adminOrgs.length === 0) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view audit logs'
      });
    }

    // Build WHERE clause with properly parameterized placeholders ($1, $2, ...)
    const whereParams: any[] = [];
    let whereClause = 'WHERE 1=1';

    // For non-platform-admins, restrict to their admin orgs only
    if (!req.user.is_platform_admin) {
      whereParams.push(adminOrgs);
      whereClause += ` AND (p.org_id = ANY($${whereParams.length}::uuid[]) OR (al.project_id IS NULL AND al.user_id IN (
        SELECT user_id FROM organization_members WHERE org_id = ANY($${whereParams.length}::uuid[])
      )))`;
    }

    if (projectId) {
      whereParams.push(projectId);
      whereClause += ` AND al.project_id = $${whereParams.length}`;
    }

    if (userId) {
      whereParams.push(userId);
      whereClause += ` AND al.user_id = $${whereParams.length}`;
    }

    if (action) {
      whereParams.push(action);
      whereClause += ` AND al.action = $${whereParams.length}`;
    }
    
    // Server-side search across actor name, email, details, and metadata
    if (search && search.trim()) {
      whereParams.push(`%${search.trim()}%`);
      const searchIdx = whereParams.length;
      whereClause += ` AND (
        u.name ILIKE $${searchIdx} OR 
        u.email ILIKE $${searchIdx} OR 
        al.details ILIKE $${searchIdx} OR 
        al.metadata::text ILIKE $${searchIdx}
      )`;
    }

    // Count query for pagination total (reuses same WHERE clause + params)
    const countSql = `
      SELECT COUNT(*) AS total
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      LEFT JOIN projects p ON p.id = al.project_id
      ${whereClause}
    `;
    const countResult = await query(countSql, whereParams);
    const total = parseInt(countResult.rows[0]?.total ?? '0', 10);

    // Data query: append limit and offset as the next two params
    const dataParams = [...whereParams, limit, offset];
    const limitIdx = dataParams.length - 1;
    const offsetIdx = dataParams.length;

    const dataSql = `
      SELECT
        al.id,
        al.action,
        al.details,
        al.metadata,
        al.created_at,
        u.name  AS actor_name,
        u.email AS actor_email,
        p.name  AS project_name,
        p.org_id AS org_id,
        COALESCE(
          al.metadata->>'targetUserName',
          (SELECT name FROM users WHERE id = (al.metadata->>'targetUserId')::uuid),
          NULL
        ) AS target_user_name
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      LEFT JOIN projects p ON p.id = al.project_id
      ${whereClause}
      ORDER BY al.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const result = await query(dataSql, dataParams);

    // Map snake_case to camelCase and strip PII for non-platform-admins
    const SNAKE_CAMEL: Record<string, string> = {
      created_at: 'createdAt', actor_name: 'actorName', actor_email: 'actorEmail',
      project_name: 'projectName', org_id: 'orgId', target_user_name: 'targetUserName',
    };
    const logs = result.rows.map((row: any) => {
      const mapped: Record<string, any> = {};
      for (const [k, v] of Object.entries(row)) {
        mapped[SNAKE_CAMEL[k] ?? k] = v;
      }
      if (!req.user.is_platform_admin) {
        delete mapped.actorEmail;
      }
      return mapped;
    });

    res.json({ logs, limit, offset, total, count: logs.length });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to list audit logs');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /audit-logs/stats — Quick overview for the dashboard
// RBAC: Only org admins/owners can view audit stats
export const getAuditStats = async (req: any, res: Response) => {
  try {
    // Get orgs where user is admin/owner
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    
    // Platform admins can view all stats, regular users must be org admins
    if (!req.user.is_platform_admin && adminOrgs.length === 0) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view audit statistics'
      });
    }

    let sqlQuery = `
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE al.action LIKE 'secret_read%')  AS reads,
        COUNT(*) FILTER (WHERE al.action LIKE 'secret_write%') AS writes,
        COUNT(*) FILTER (WHERE al.created_at > now() - interval '24 hours') AS last_24h
      FROM audit_logs al
      LEFT JOIN projects p ON p.id = al.project_id
      WHERE 1=1
    `;
    const params: any[] = [];

    // For non-platform-admins, restrict to their admin orgs
    if (!req.user.is_platform_admin) {
      params.push(adminOrgs);
      sqlQuery += ` AND (p.org_id = ANY($${params.length}::uuid[]) OR (al.project_id IS NULL AND al.user_id IN (
        SELECT user_id FROM organization_members WHERE org_id = ANY($${params.length}::uuid[])
      )))`;
    }

    const result = await query(sqlQuery, params);
    const raw = result.rows[0];
    // Map stat keys to camelCase
    const stats = {
      total: raw.total,
      reads: raw.reads,
      writes: raw.writes,
      last24h: raw.last_24h,
    };
    res.json({ stats });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to get audit stats');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
