import type { Response } from 'express';
import { query, logAudit } from '../db/db';
import logger from '../utils/logger';
import { deleteSessionById } from '../utils/sessionManager';

// MAX_SESSION_LOG_LIMIT: caps query results to prevent excessive data transfer
const MAX_SESSION_LOG_LIMIT = 500;

// Consistent camelCase mapping for API responses.
// DB columns are snake_case (user_id, created_at, etc.) but the API contract
// must return camelCase for consistency with JSON conventions.
const SNAKE_TO_CAMEL_MAP: Record<string, string> = {
  user_id: 'userId',
  session_id: 'sessionId',
  user_name: 'userName',
  user_email: 'userEmail',
  ip_address: 'ipAddress',
  user_agent: 'userAgent',
  created_at: 'createdAt',
  expires_at: 'expiresAt',
  session_started: 'sessionStarted',
  last_activity_at: 'lastActivityAt',
  minutes_remaining: 'minutesRemaining',
  is_current_session: 'isCurrentSession',
  org_id: 'orgId',
  org_name: 'orgName',
  user_role_in_org: 'userRoleInOrg',
  total_sessions: 'totalSessions',
  unique_users: 'uniqueUsers',
  unique_ips: 'uniqueIps',
  last_24h: 'last24h',
};

function toCamelCase<T extends Record<string, any>>(row: T): Record<string, any> {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    const camelKey = SNAKE_TO_CAMEL_MAP[key] ?? key;
    result[camelKey] = value;
  }
  return result;
}

function mapRows<T extends Record<string, any>[]>(rows: T): Record<string, any>[] {
  return rows.map(toCamelCase);
}

// Helper: Get user's admin orgs (where they are admin or owner)
async function getUserAdminOrgs(userId: string): Promise<string[]> {
  const result = await query(
    `SELECT org_id FROM organization_members WHERE user_id = $1 AND role IN ('admin', 'owner')`,
    [userId]
  );
  return result.rows.map(r => r.org_id);
}

// Helper: Parse user agent for device info
function parseUserAgent(userAgent: string | null): {
  browser: string;
  os: string;
  device: string;
} {
  if (!userAgent) {
    return { browser: 'Unknown', os: 'Unknown', device: 'Unknown' };
  }

  const result = { browser: 'Unknown', os: 'Unknown', device: 'Unknown' };

  // Browser detection
  if (userAgent.includes('Chrome') && !userAgent.includes('Edg')) {
    result.browser = 'Chrome';
  } else if (userAgent.includes('Firefox')) {
    result.browser = 'Firefox';
  } else if (userAgent.includes('Safari') && !userAgent.includes('Chrome')) {
    result.browser = 'Safari';
  } else if (userAgent.includes('Edg')) {
    result.browser = 'Edge';
  } else if (userAgent.includes('Opera') || userAgent.includes('OPR')) {
    result.browser = 'Opera';
  }

  // OS detection
  if (userAgent.includes('Windows')) {
    result.os = 'Windows';
  } else if (userAgent.includes('Mac OS X')) {
    result.os = 'macOS';
  } else if (userAgent.includes('Linux')) {
    result.os = 'Linux';
  } else if (userAgent.includes('Android')) {
    result.os = 'Android';
  } else if (userAgent.includes('iOS') || userAgent.includes('iPhone') || userAgent.includes('iPad')) {
    result.os = 'iOS';
  }

  // Device detection
  if (userAgent.includes('Mobile') || userAgent.includes('Android') || userAgent.includes('iPhone')) {
    result.device = 'Mobile';
  } else if (userAgent.includes('Tablet') || userAgent.includes('iPad')) {
    result.device = 'Tablet';
  } else {
    result.device = 'Desktop';
  }

  return result;
}

// POST /session-logs/track - Track session lifecycle event
export const trackSessionEvent = async (
  userId: string,
  sessionId: string | null,
  action: 'session_created' | 'session_terminated' | 'session_expired' | 'session_revoked' | 'session_extended',
  ipAddress: string | null,
  userAgent: string | null,
  metadata?: Record<string, any>
) => {
  try {
    const deviceInfo = parseUserAgent(userAgent);
    
    await query(
      `INSERT INTO user_session_logs 
       (user_id, session_id, action, ip_address, user_agent, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        userId,
        sessionId,
        action,
        ipAddress,
        userAgent,
        JSON.stringify({
          ...metadata,
          device: deviceInfo,
          timestamp: new Date().toISOString(),
        }),
      ]
    );
    
    logger.debug({ userId, sessionId, action }, 'Session event tracked');
  } catch (err: any) {
    logger.error({ err: err.message, userId, action }, 'Failed to track session event');
    // Don't throw - session tracking is non-critical
  }
};

// GET /session-logs - List session logs for admin's orgs
export const listSessionLogs = async (req: any, res: Response) => {
  const { userId, action, search } = req.query;

  // Clamp limit to MAX_SESSION_LOG_LIMIT; default 100
  const rawLimit = Number(req.query.limit ?? 100);
  const limit = Math.min(isNaN(rawLimit) || rawLimit <= 0 ? 100 : rawLimit, MAX_SESSION_LOG_LIMIT);
  const rawOffset = Number(req.query.offset ?? 0);
  const offset = isNaN(rawOffset) || rawOffset < 0 ? 0 : rawOffset;

  try {
    // Get orgs where user is admin/owner
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    
    // Platform admins can view all logs, regular users must be org admins
    if (!req.user.is_platform_admin && adminOrgs.length === 0) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view session logs'
      });
    }

    // Build WHERE clause
    const whereParams: any[] = [];
    let whereClause = 'WHERE 1=1';

    // SECURITY FIX: For non-platform-admins, restrict to their admin orgs
    // Use EXISTS with proper org membership check to ensure isolation
    if (!req.user.is_platform_admin) {
      whereParams.push(adminOrgs);
      // SECURITY: User must be a member of at least one org that the admin manages
      // This prevents seeing logs of users who are in other orgs the admin is not part of
      whereClause += ` AND EXISTS (
        SELECT 1 FROM organization_members om 
        WHERE om.user_id = usl.user_id 
        AND om.org_id = ANY($${whereParams.length}::uuid[])
      )`;
    }

    if (userId) {
      whereParams.push(userId);
      whereClause += ` AND usl.user_id = $${whereParams.length}`;
    }

    if (action) {
      whereParams.push(action);
      whereClause += ` AND usl.action = $${whereParams.length}`;
    }
    
    // Server-side search across user info and metadata
    if (search && search.trim()) {
      whereParams.push(`%${search.trim()}%`);
      const searchIdx = whereParams.length;
      whereClause += ` AND (
        u.name ILIKE $${searchIdx} OR 
        u.email ILIKE $${searchIdx} OR 
        usl.ip_address ILIKE $${searchIdx} OR
        usl.user_agent ILIKE $${searchIdx} OR
        usl.metadata::text ILIKE $${searchIdx}
      )`;
    }

    // Count query for pagination
    const countSql = `
      SELECT COUNT(*) AS total
      FROM user_session_logs usl
      LEFT JOIN users u ON u.id = usl.user_id
      ${whereClause}
    `;
    const countResult = await query(countSql, whereParams);
    const total = parseInt(countResult.rows[0]?.total ?? '0', 10);

    // Data query
    const dataParams = [...whereParams, limit, offset];
    const limitIdx = dataParams.length - 1;
    const offsetIdx = dataParams.length;

    const dataSql = `
      SELECT
        usl.id,
        usl.user_id,
        usl.session_id,
        usl.action,
        usl.ip_address,
        usl.user_agent,
        usl.metadata,
        usl.created_at,
        u.name AS user_name,
        u.email AS user_email
      FROM user_session_logs usl
      LEFT JOIN users u ON u.id = usl.user_id
      ${whereClause}
      ORDER BY usl.created_at DESC
      LIMIT $${limitIdx} OFFSET $${offsetIdx}
    `;

    const result = await query(dataSql, dataParams);

    // Map to consistent camelCase and strip email for non-platform-admins
    const logs = mapRows(result.rows).map((row: any) => {
      if (!req.user.is_platform_admin) {
        const { userEmail, ...rest } = row;
        return rest;
      }
      return row;
    });

    res.json({ logs, limit, offset, total, count: logs.length });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to list session logs');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /session-logs/stats - Session statistics for dashboard
export const getSessionStats = async (req: any, res: Response) => {
  try {
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    
    if (!req.user.is_platform_admin && adminOrgs.length === 0) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view session statistics'
      });
    }

    let sqlQuery = `
      SELECT
        COUNT(*) AS total_sessions,
        COUNT(*) FILTER (WHERE usl.action = 'session_created') AS created,
        COUNT(*) FILTER (WHERE usl.action = 'session_terminated') AS terminated,
        COUNT(*) FILTER (WHERE usl.action = 'session_expired') AS expired,
        COUNT(*) FILTER (WHERE usl.action = 'session_revoked') AS revoked,
        COUNT(*) FILTER (WHERE usl.created_at > now() - interval '24 hours') AS last_24h,
        COUNT(DISTINCT usl.user_id) AS unique_users,
        COUNT(DISTINCT usl.ip_address) AS unique_ips
      FROM user_session_logs usl
      LEFT JOIN users u ON u.id = usl.user_id
      WHERE 1=1
    `;
    const params: any[] = [];

    // SECURITY FIX: Strict org isolation for stats
    if (!req.user.is_platform_admin) {
      params.push(adminOrgs);
      // User must be a member of at least one org that the admin manages
      sqlQuery += ` AND EXISTS (
        SELECT 1 FROM organization_members om 
        WHERE om.user_id = usl.user_id 
        AND om.org_id = ANY($${params.length}::uuid[])
      )`;
    }

    const result = await query(sqlQuery, params);
    res.json({ stats: toCamelCase(result.rows[0]) });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to get session stats');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /sessions/active - List currently active sessions
// Uses the org_user_sessions materialized view for fast pre-joined reads.
// Falls back to direct table queries if the view is stale or missing.
export const listActiveSessions = async (req: any, res: Response) => {
  try {
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    
    if (!req.user.is_platform_admin && adminOrgs.length === 0) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view active sessions'
      });
    }

    const { userId, orgId } = req.query;

    // SECURITY: Verify orgId is in admin's allowed orgs before querying
    if (orgId && !req.user.is_platform_admin && !adminOrgs.includes(orgId)) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'You do not have access to this organization'
      });
    }

    // Use the materialized view for fast pre-joined reads.
    // The view is refreshed periodically and already contains org membership,
    // session data, and user info — no runtime JOINs needed.
    let sqlQuery = `
      SELECT
        ous.session_id,
        ous.user_id,
        ous.user_name,
        ous.user_email,
        ous.expires_at,
        ous.session_started,
        ous.ip_address,
        ous.user_agent,
        EXTRACT(EPOCH FROM (ous.expires_at - now())) / 60 as minutes_remaining,
        ous.last_activity_at,
        ous.org_id,
        ous.org_name,
        o.name as org_name
      FROM org_user_sessions ous
      LEFT JOIN organizations o ON o.id = ous.org_id
      WHERE ous.expires_at > now()
    `;
    const params: any[] = [];

    // SECURITY: Strict org isolation via the view's org_id column
    if (!req.user.is_platform_admin) {
      params.push(adminOrgs);
      sqlQuery += ` AND ous.org_id = ANY($${params.length}::uuid[])`;
    }

    if (userId) {
      params.push(userId);
      sqlQuery += ` AND ous.user_id = $${params.length}`;
    }

    if (orgId) {
      params.push(orgId);
      sqlQuery += ` AND ous.org_id = $${params.length}`;
    }

    sqlQuery += ` ORDER BY ous.last_activity_at DESC NULLS LAST, ous.session_started DESC`;

    let result;
    try {
      result = await query(sqlQuery, params);
    } catch (viewErr: any) {
      // Fallback: if the materialized view doesn't exist or is corrupted,
      // fall back to the direct table query approach
      logger.warn({ err: viewErr.message }, 'org_user_sessions view query failed, falling back to direct query');
      
      const fallbackParams: any[] = [];
      let fallbackQuery = `
        SELECT DISTINCT ON (us.id)
          us.id as session_id,
          us.user_id,
          u.name as user_name,
          u.email as user_email,
          us.expires_at,
          us.created_at as session_started,
          us.ip_address,
          us.user_agent,
          EXTRACT(EPOCH FROM (us.expires_at - now())) / 60 as minutes_remaining,
          us.last_activity_at,
          om.org_id,
          org.name as org_name
        FROM user_sessions us
        JOIN users u ON u.id = us.user_id
        INNER JOIN organization_members om ON om.user_id = u.id
        LEFT JOIN organizations org ON org.id = om.org_id
        WHERE us.expires_at > now()
      `;

      if (!req.user.is_platform_admin) {
        fallbackParams.push(adminOrgs);
        fallbackQuery += ` AND om.org_id = ANY($${fallbackParams.length}::uuid[])`;
      }
      if (userId) {
        fallbackParams.push(userId);
        fallbackQuery += ` AND us.user_id = $${fallbackParams.length}`;
      }
      if (orgId) {
        fallbackParams.push(orgId);
        fallbackQuery += ` AND om.org_id = $${fallbackParams.length}`;
      }

      fallbackQuery += ` ORDER BY us.id, us.last_activity_at DESC NULLS LAST, us.created_at DESC`;
      result = await query(fallbackQuery, fallbackParams);
    }

    // Deduplicate sessions (user may be in multiple orgs the admin manages)
    const seenSessionIds = new Set<string>();
    const sessions = result.rows.filter((row: any) => {
      if (seenSessionIds.has(row.session_id)) {
        return false;
      }
      seenSessionIds.add(row.session_id);
      return true;
    }).map((row: any) => {
      const deviceInfo = parseUserAgent(row.user_agent);
      const { user_email, user_agent, ...rest } = row;
      const mapped = toCamelCase(rest);
      
      return {
        ...mapped,
        device: deviceInfo,
        userAgent: req.user.is_platform_admin ? user_agent : undefined,
        userEmail: req.user.is_platform_admin ? user_email : undefined,
      };
    });

    res.json({ 
      sessions,
      count: sessions.length,
      timestamp: new Date().toISOString()
    });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to list active sessions');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /sessions/:sessionId/terminate - Force terminate a session (admin only)
export const terminateSession = async (req: any, res: Response) => {
  const { sessionId } = req.params;

  try {
    const adminOrgs = await getUserAdminOrgs(req.user.id);
    
    if (!req.user.is_platform_admin && adminOrgs.length === 0) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can terminate sessions'
      });
    }

    // Get session details before deletion for audit
    // SECURITY FIX: Check all orgs the target user belongs to, not just one
    const sessionCheck = await query(
      `SELECT us.id, us.user_id, u.name as user_name, u.email as user_email,
              ARRAY_AGG(DISTINCT om.org_id) FILTER (WHERE om.org_id IS NOT NULL) as user_org_ids
       FROM user_sessions us
       JOIN users u ON u.id = us.user_id
       LEFT JOIN organization_members om ON om.user_id = u.id
       WHERE us.id = $1
       GROUP BY us.id, us.user_id, u.name, u.email`,
      [sessionId]
    );

    if (!sessionCheck.rows.length) {
      return res.status(404).json({ error: 'Session not found.' });
    }

    const session = sessionCheck.rows[0];

    // SECURITY FIX: Verify admin has access to this user's org
    // Admin must share at least one org with the target user
    if (!req.user.is_platform_admin) {
      const userOrgIds: string[] = session.user_org_ids || [];
      const hasSharedOrg = userOrgIds.some((orgId: string) => adminOrgs.includes(orgId));
      
      if (!hasSharedOrg) {
        logger.warn({
          adminId: req.user.id,
          targetUserId: session.user_id,
          adminOrgs,
          userOrgIds
        }, 'Attempted session termination outside authorized orgs');
        return res.status(403).json({ 
          error: 'Access denied',
          message: 'Cannot terminate sessions outside your organization.' 
        });
      }
    }

    // Cannot terminate your own session via this endpoint (prevents lockout)
    if (session.user_id === req.user.id) {
      return res.status(400).json({ error: 'Cannot terminate your own session. Use logout instead.' });
    }

    // Delete the session across ALL stores (DB + Redis + in-memory cache)
    // Previously only deleted from DB, leaving cached sessions valid for up to 14 days
    const deleted = await deleteSessionById(sessionId);
    if (!deleted) {
      return res.status(404).json({ error: 'Session not found or already terminated.' });
    }

    // Track the termination
    await trackSessionEvent(
      session.user_id,
      sessionId,
      'session_revoked',
      req.ip || null,
      req.get('user-agent') || null,
      { terminatedBy: req.user.id, terminatedByName: req.user.name, reason: 'admin_termination' }
    );

    // Also log to main audit log
    logAudit(req.user.id, null, 'session_terminated_by_admin', {
      targetUserId: session.user_id,
      targetUserName: session.user_name,
      sessionId,
      reason: 'admin_termination'
    });

    logger.info({ 
      adminId: req.user.id, 
      targetUserId: session.user_id, 
      sessionId 
    }, 'Session terminated by admin');

    res.json({ success: true, message: 'Session terminated successfully.' });
  } catch (err: any) {
    logger.error({ err: err.message, sessionId, adminId: req.user?.id }, 'Failed to terminate session');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /sessions/my-sessions - List current user's own sessions
export const listMySessions = async (req: any, res: Response) => {
  try {
    const result = await query(
      `SELECT 
        us.id as session_id,
        us.expires_at,
        us.created_at as session_started,
        us.ip_address,
        us.user_agent,
        us.last_activity_at,
        EXTRACT(EPOCH FROM (us.expires_at - now())) / 60 as minutes_remaining,
        CASE WHEN us.id = (
          SELECT id FROM user_sessions 
          WHERE token_hash = $2 AND expires_at > now()
        ) THEN true ELSE false END as is_current_session
      FROM user_sessions us
      WHERE us.user_id = $1 AND us.expires_at > now()
      ORDER BY us.last_activity_at DESC NULLS LAST, us.created_at DESC`,
      [req.user.id, req.sessionTokenHash || '']
    );

    const sessions = result.rows.map((row: any) => {
      const deviceInfo = parseUserAgent(row.user_agent);
      const { user_agent, ...rest } = row;
      const mapped = toCamelCase(rest);
      return {
        ...mapped,
        device: deviceInfo,
        userAgent: undefined, // Don't expose full UA even to self
      };
    });

    res.json({ sessions, count: sessions.length });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Failed to list user sessions');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
