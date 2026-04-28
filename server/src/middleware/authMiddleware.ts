import type { Request, Response, NextFunction } from 'express';
import logger from '../utils/logger';
import { getSession } from '../utils/sessionManager';
import { query, hashSessionToken } from '../db/db';

const LAST_ACTIVE_DEBOUNCE_MS = 5 * 60 * 1000; // 5 minutes
const lastUpdateCache = new Map<string, number>();

// Cleanup old entries every hour to prevent unbounded memory growth
setInterval(() => {
  const now = Date.now();
  const threshold = now - 24 * 60 * 60 * 1000; // 24 hours
  let cleaned = 0;
  for (const [key, timestamp] of lastUpdateCache.entries()) {
    if (timestamp < threshold) {
      lastUpdateCache.delete(key);
      cleaned++;
    }
  }
  if (cleaned > 0) {
    logger.debug({ cleaned, remaining: lastUpdateCache.size }, 'Cleaned old session activity cache entries');
  }
}, 60 * 60 * 1000); // Run every hour

const SESSION_COOKIE = 'denv_session';

// Extract session token from cookie or Authorization header (for CLI)
function extractToken(req: Request): string | null {
  // Authorization: Bearer <token>
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7);
  }

  // Cookie
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader
    .split(';')
    .map(c => c.trim())
    .find(c => c.startsWith(`${SESSION_COOKIE}=`));

  // MIN-01 FIX: Use slice(1).join('=') instead of [1] to preserve base64 cookie values
  // that may contain '=' padding characters.
  return match ? match.split('=').slice(1).join('=') : null;

}

export const requireAuth = async (req: any, res: Response, next: NextFunction) => {
  const token = extractToken(req);
  if (!token) {
    logger.debug({ path: req.path }, 'Auth denied: No token provided');
    return res.status(401).json({ error: 'Not authenticated.' });
  }

  try {
    const session = await getSession(token);
    if (!session) {
      logger.warn({ path: req.path }, 'Auth denied: Session expired or invalid');
      return res.status(401).json({ error: 'Session expired or invalid.' });
    }

    req.user = {
      id: session.userId,
      email: session.email,
      name: session.name,
      is_platform_admin: session.is_platform_admin,
      role: session.is_platform_admin ? 'admin' : 'member',
    };

    // Store token hash for session correlation (used by listMySessions)
    req.sessionTokenHash = hashSessionToken(token);

    // Track session activity (debounced, non-blocking)
    try {
      const tokenHash = hashSessionToken(token);
      const now = Date.now();
      const lastUpdate = lastUpdateCache.get(tokenHash);
      
      if (!lastUpdate || (now - lastUpdate) > LAST_ACTIVE_DEBOUNCE_MS) {
        lastUpdateCache.set(tokenHash, now);
        // Fire-and-forget: don't await, don't block request
        query(
          'UPDATE user_sessions SET last_activity_at = now() WHERE token_hash = $1 AND expires_at > now()',
          [tokenHash]
        ).catch(() => {}); // Silently ignore errors - this is non-critical
      }
    } catch {
      // Silently ignore tracking errors
    }

    next();
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user?.id }, 'Identity lookup failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

export const requireAdmin = (req: any, res: Response, next: NextFunction) => {
  if (!req.user?.is_platform_admin) {
    logger.warn({ userId: req.user?.id, path: req.path }, 'Admin access requirement failed');
    return res.status(403).json({ error: 'Admin access required.' });
  }
  next();
};

// Middleware to check if user is org admin/owner OR platform admin
export const requireOrgAdmin = async (req: any, res: Response, next: NextFunction) => {
  try {
    // Platform admins can always access
    if (req.user?.is_platform_admin) {
      return next();
    }
    
    // Check if user is admin/owner of any org
    const result = await query(
      `SELECT 1 FROM organization_members WHERE user_id = $1 AND role IN ('admin', 'owner') LIMIT 1`,
      [req.user?.id]
    );
    
    if (result.rows.length === 0) {
      logger.warn({ userId: req.user?.id, path: req.path }, 'Org admin access requirement failed');
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can access this resource'
      });
    }
    
    next();
  } catch (err) {
    logger.error({ err, userId: req.user?.id }, 'Org admin check failed');
    return res.status(500).json({ error: 'Internal server error.' });
  }
};
