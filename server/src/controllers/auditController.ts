import type { Response } from 'express';
import { query } from '../db/db';
import logger from '../utils/logger';

// MAX_AUDIT_LIMIT: caps ?limit= to prevent full-table dumps via a single request.
const MAX_AUDIT_LIMIT = 500;

// GET /audit-logs — Universal forensic stream with advanced filtering
export const listAuditLogs = async (req: any, res: Response) => {
  const { projectId, userId, action } = req.query;

  // Clamp limit to MAX_AUDIT_LIMIT; default 100. No uncapped dumps.
  const rawLimit = Number(req.query.limit ?? 100);
  const limit = Math.min(isNaN(rawLimit) || rawLimit <= 0 ? 100 : rawLimit, MAX_AUDIT_LIMIT);
  const rawOffset = Number(req.query.offset ?? 0);
  const offset = isNaN(rawOffset) || rawOffset < 0 ? 0 : rawOffset;

  try {
    // Build WHERE clause with properly parameterized placeholders ($1, $2, ...)
    const whereParams: any[] = [];
    let whereClause = 'WHERE 1=1';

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

    // RBAC: Non-admins can only see logs for projects they are members of.
    // MED-01 FIX: Wrap the OR clause in explicit parentheses to ensure correct operator
    // precedence. Without parentheses, the AND inside binds incorrectly with the outer OR,
    // potentially surfacing system-level logs (project_id IS NULL) to non-admins.
    if (!req.user.is_platform_admin) {
      whereParams.push(req.user.id);
      const p = whereParams.length;
      whereClause += ` AND (
        al.project_id IN (SELECT project_id FROM project_members WHERE user_id = $${p})
        OR (al.project_id IS NULL AND al.user_id = $${p})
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
    // limitIdx and offsetIdx are 1-based PostgreSQL param positions ($N)
    const limitIdx = dataParams.length - 1;   // position of limit  (e.g. $3)
    const offsetIdx = dataParams.length;       // position of offset (e.g. $4)

    const dataSql = `
      SELECT
        al.id,
        al.action,
        al.details,
        al.metadata,
        al.created_at,
        u.name  AS actor_name,
        u.email AS actor_email,
        p.name  AS project_name
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      LEFT JOIN projects p ON p.id = al.project_id
      ${whereClause}
      ORDER BY al.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const result = await query(dataSql, dataParams);

    // MED-NEW-01 FIX: Strip actor_email from audit log responses for non-platform-admins.
    // Exposing every actor's email to all project members is a PII leak.
    const logs = result.rows.map((row: any) => {
      if (req.user.is_platform_admin) return row;
      const { actor_email, ...safeRow } = row;
      return safeRow;
    });

    res.json({ logs, limit, offset, total, count: logs.length });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to list audit logs');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /audit-logs/stats — Quick overview for the dashboard
export const getAuditStats = async (req: any, res: Response) => {
  try {
    let sqlQuery = `
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE action LIKE 'secret_read%')  AS reads,
        COUNT(*) FILTER (WHERE action LIKE 'secret_write%') AS writes,
        COUNT(*) FILTER (WHERE created_at > now() - interval '24 hours') AS last_24h
      FROM audit_logs
      WHERE 1=1
    `;
    const params: any[] = [];

    if (!req.user.is_platform_admin) {
      params.push(req.user.id);
      sqlQuery += ` AND project_id IN (SELECT project_id FROM project_members WHERE user_id = $1)`;
    }

    const result = await query(sqlQuery, params);
    res.json({ stats: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to get audit stats');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
