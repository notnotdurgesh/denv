import type { Request, Response, NextFunction } from 'express';
import logger from '../utils/logger';
import { getSession } from '../utils/sessionManager';

const SESSION_COOKIE = 'synkrypt_session';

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
