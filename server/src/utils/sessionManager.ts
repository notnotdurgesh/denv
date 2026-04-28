import crypto from 'crypto';
import { query, hashSessionToken } from '../db/db';
import logger from './logger';
import { redis, connectRedis } from './redisClient';
import { trackSessionEvent } from '../controllers/sessionLogsController';
import { runAllCleanupJobs } from '../jobs/sessionLogsCleanup';

const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS) || 1000 * 60 * 60 * 24 * 14; // 14 days
const CLEANUP_INTERVAL_MS = Number(process.env.SESSION_CLEANUP_INTERVAL_MS) || 1000 * 60 * 60; // 1 hour
const REDIS_SESSION_PREFIX = 'denv:session:';

interface CachedSession {
  userId: string;
  email: string;
  name: string;
  is_platform_admin: boolean;
  expiresAt: Date;
}

const sessionCache = new Map<string, CachedSession>();
// MAX_SESSION_CACHE_SIZE: Cap in-memory session entries to prevent unbounded memory growth
// under sustained load or token-stuffing attacks. When exceeded, expired entries are
// pruned first; if still over limit, oldest entries are evicted (LRU-style).
const MAX_SESSION_CACHE_SIZE = Number(process.env.SESSION_CACHE_MAX_SIZE) || 10_000;

function isExpired(session: CachedSession) {
  return session.expiresAt.getTime() <= Date.now();
}

function getRedisKey(tokenHash: string) {
  return `${REDIS_SESSION_PREFIX}${tokenHash}`;
}

function pruneCache() {
  const now = Date.now();
  let removed = 0;
  for (const [tokenHash, session] of sessionCache.entries()) {
    if (session.expiresAt.getTime() <= now) {
      sessionCache.delete(tokenHash);
      removed += 1;
    }
  }
  if (removed > 0) {
    logger.debug({ removed }, 'Expired session cache entries removed');
  }
}

async function setRedisSession(tokenHash: string, session: CachedSession) {
  try {
    await connectRedis();
    if (!redis.isOpen) return;
    const ttl = Math.max(1, Math.ceil((session.expiresAt.getTime() - Date.now()) / 1000));
    await redis.set(getRedisKey(tokenHash), JSON.stringify(session), { EX: ttl });
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Failed to write session to Redis; continuing without cache');
  }
}

async function deleteRedisSession(tokenHash: string) {
  try {
    await connectRedis();
    if (!redis.isOpen) return;
    await redis.del(getRedisKey(tokenHash));
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Failed to delete session from Redis');
  }
}

async function loadSessionFromRedis(tokenHash: string): Promise<CachedSession | null> {
  try {
    await connectRedis();
    if (!redis.isOpen) return null;

    const payload = await redis.get(getRedisKey(tokenHash));
    if (!payload) return null;

    const parsed = JSON.parse(payload) as CachedSession;
    parsed.expiresAt = new Date(parsed.expiresAt);
    if (isExpired(parsed)) {
      await deleteRedisSession(tokenHash);
      return null;
    }

    sessionCache.set(tokenHash, parsed);
    return parsed;
  } catch (err: any) {
    logger.warn({ err: err.message }, 'Redis session read failed; falling back to database');
    return null;
  }
}

async function loadSessionFromDb(tokenHash: string): Promise<CachedSession | null> {
  const result = await query(
    `SELECT s.user_id, u.email, u.name, u.is_platform_admin, s.expires_at
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  );

  if (!result.rows.length) {
    sessionCache.delete(tokenHash);
    await deleteRedisSession(tokenHash);
    return null;
  }

  const row = result.rows[0];
  const session: CachedSession = {
    userId: row.user_id,
    email: row.email,
    name: row.name,
    is_platform_admin: row.is_platform_admin,
    expiresAt: new Date(row.expires_at),
  };

  sessionCache.set(tokenHash, session);
  await setRedisSession(tokenHash, session);
  return session;
}

export const getSession = async (token: string) => {
  const tokenHash = hashSessionToken(token);
  const cached = sessionCache.get(tokenHash);
  if (cached) {
    if (isExpired(cached)) {
      sessionCache.delete(tokenHash);
      await deleteRedisSession(tokenHash);
      return null;
    }
    return cached;
  }

  const redisSession = await loadSessionFromRedis(tokenHash);
  if (redisSession) return redisSession;

  const dbSession = await loadSessionFromDb(tokenHash);
  // Evict if cache is at capacity before adding new entry
  if (dbSession && sessionCache.size >= MAX_SESSION_CACHE_SIZE) {
    pruneCache();
    if (sessionCache.size >= MAX_SESSION_CACHE_SIZE) {
      // Still over limit after pruning expired — evict oldest entries (Map preserves insertion order)
      const toEvict = Math.ceil(MAX_SESSION_CACHE_SIZE * 0.1); // evict 10%
      let evicted = 0;
      for (const key of sessionCache.keys()) {
        if (evicted >= toEvict) break;
        sessionCache.delete(key);
        evicted++;
      }
      logger.warn({ evicted, cacheSize: sessionCache.size }, 'Session cache at capacity: evicted oldest entries');
    }
  }
  return dbSession;
};

export const deleteSession = async (token: string) => {
  const tokenHash = hashSessionToken(token);
  sessionCache.delete(tokenHash);
  await deleteRedisSession(tokenHash);
  await query('DELETE FROM user_sessions WHERE token_hash = $1', [tokenHash]);
};

// Delete a session by its ID (not token) — used by admin termination.
// Must invalidate all three stores (memory, Redis, DB) to prevent
// the terminated user from retaining access via cached session data.
export const deleteSessionById = async (sessionId: string): Promise<{ userId: string; tokenHash: string } | null> => {
  // 1. Look up token_hash and user_id before deleting
  const lookup = await query(
    'SELECT token_hash, user_id FROM user_sessions WHERE id = $1',
    [sessionId]
  );
  if (!lookup.rows.length) return null;

  const { token_hash: tokenHash, user_id: userId } = lookup.rows[0];

  // 2. Clear in-memory cache
  sessionCache.delete(tokenHash);

  // 3. Clear Redis cache
  await deleteRedisSession(tokenHash);

  // 4. Delete from DB
  await query('DELETE FROM user_sessions WHERE id = $1', [sessionId]);

  return { userId, tokenHash };
};

// SILENT-06/07 FIX: Delete ALL sessions for a user across memory, Redis, and DB.
// Without this, password resets and admin key rotations leave stale sessions in
// the in-memory and Redis caches — the user (or attacker with a stolen token)
// retains access until the cache entry naturally expires (up to 14 days).
export const deleteAllUserSessions = async (userId: string) => {
  // 1. Remove all in-memory cache entries for this user
  for (const [tokenHash, session] of sessionCache.entries()) {
    if (session.userId === userId) {
      sessionCache.delete(tokenHash);
    }
  }

  // 2. Remove all Redis sessions for this user
  try {
    await connectRedis();
    if (redis.isOpen) {
      // Scan for session keys belonging to this user
      let cursor = 0;
      do {
        const scanResult = await redis.scan(cursor, { MATCH: `${REDIS_SESSION_PREFIX}*`, COUNT: 200 });
        cursor = Number(scanResult.cursor);
        const keys = scanResult.keys;
        if (keys.length > 0) {
          const values = await redis.mGet(keys);
          for (let i = 0; i < keys.length; i++) {
            const val = values[i];
            if (val) {
              try {
                const parsed = JSON.parse(val as string) as CachedSession;
                if (parsed.userId === userId) {
                  await redis.del(keys[i]!);
                }
              } catch { /* skip malformed */ }
            }
          }
        }
      } while (cursor !== 0);
    }
  } catch (err: any) {
    logger.warn({ err: err.message, userId }, 'Failed to clear Redis sessions for user; DB deletion will still work');
  }

  // 3. Get session IDs before deleting for audit trail
  const sessionsToDelete = await query(
    'SELECT id FROM user_sessions WHERE user_id = $1',
    [userId]
  );

  // 4. Delete all DB sessions for this user
  const result = await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]);
  const deleted = result.rowCount ?? 0;

  // 5. Track revocation events for audit trail (fire-and-forget, non-blocking)
  for (const session of sessionsToDelete.rows) {
    trackSessionEvent(
      userId,
      session.id,
      'session_revoked',
      null,
      null,
      { reason: 'bulk_invalidation', revokedCount: deleted }
    ).catch(() => {}); // Silently ignore tracking errors
  }

  logger.info({ userId, deleted }, 'All user sessions invalidated');
};

export const createSession = async (
  userId: string,
  ipAddress?: string,
  userAgent?: string
) => {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const userResult = await query(
    'SELECT email, name, is_platform_admin FROM users WHERE id = $1',
    [userId],
  );
  if (!userResult.rows.length) {
    throw new Error('Unable to create session for missing user.');
  }

  // Get session ID from the insert
  const insertResult = await query(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at, ip_address, user_agent, last_activity_at) 
     VALUES ($1, $2, $3, $4, $5, now())
     RETURNING id`,
    [userId, tokenHash, expiresAt, ipAddress || null, userAgent || null],
  );
  
  const sessionId = insertResult.rows[0]?.id;

  const row = userResult.rows[0];
  const session: CachedSession = {
    userId,
    email: row.email,
    name: row.name,
    is_platform_admin: row.is_platform_admin,
    expiresAt,
  };

  sessionCache.set(tokenHash, session);
  await setRedisSession(tokenHash, session);

  // Track session creation event
  await trackSessionEvent(
    userId,
    sessionId,
    'session_created',
    ipAddress || null,
    userAgent || null,
    { sessionTokenHash: tokenHash.substring(0, 16) + '...' } // Log partial hash for correlation
  );

  return token;
};

export const cleanupExpiredSessions = async () => {
  try {
    // Get expired sessions before deleting to track them
    const expiredResult = await query(
      'SELECT id, user_id FROM user_sessions WHERE expires_at <= now()'
    );
    
    // Chunked concurrent tracking with backpressure.
    // Process in chunks of 50 to prevent connection pool exhaustion when
    // thousands of sessions expire after extended downtime.
    const TRACK_CHUNK_SIZE = 50;
    if (expiredResult.rows.length > 0) {
      for (let i = 0; i < expiredResult.rows.length; i += TRACK_CHUNK_SIZE) {
        const chunk = expiredResult.rows.slice(i, i + TRACK_CHUNK_SIZE);
        await Promise.allSettled(
          chunk.map((session: any) =>
            trackSessionEvent(
              session.user_id,
              session.id,
              'session_expired',
              null,
              null,
              { reason: 'scheduled_cleanup' }
            )
          )
        );
      }
    }
    
    // Now delete them
    const result = await query('DELETE FROM user_sessions WHERE expires_at <= now() RETURNING id');
    pruneCache();
    const deleted = result.rowCount ?? 0;
    if (deleted > 0) {
      logger.info({ deleted }, 'Expired sessions cleaned up');
    }
    return deleted;
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to cleanup expired sessions');
    return 0;
  }
};

const LOGS_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const VIEW_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

// Refresh the org_user_sessions materialized view so listActiveSessions
// reads up-to-date data. Uses CONCURRENTLY to avoid locking reads.
const refreshOrgUserSessionsView = async () => {
  try {
    await query('SELECT refresh_org_user_sessions()');
    logger.debug('org_user_sessions materialized view refreshed');
  } catch (err: any) {
    // Non-critical: listActiveSessions has a fallback to direct queries
    logger.warn({ err: err.message }, 'Failed to refresh org_user_sessions view (non-critical, fallback available)');
  }
};

export const startSessionCleanup = () => {
  // Run session cleanup immediately and then hourly
  cleanupExpiredSessions().catch(() => undefined);
  const sessionInterval = setInterval(() => {
    cleanupExpiredSessions().catch(() => undefined);
  }, CLEANUP_INTERVAL_MS);
  if (typeof sessionInterval.unref === 'function') {
    sessionInterval.unref();
  }

  // Run logs cleanup once per day (24 hours)
  // This includes session logs, audit logs, email logs, and expired invitations
  const logsInterval = setInterval(() => {
    runAllCleanupJobs().catch((err) => {
      logger.error({ err }, 'Scheduled logs cleanup job failed');
    });
  }, LOGS_CLEANUP_INTERVAL_MS);
  
  // Run initial logs cleanup after 5 minutes (staggered from session cleanup)
  setTimeout(() => {
    runAllCleanupJobs().catch((err) => {
      logger.error({ err }, 'Initial logs cleanup job failed');
    });
  }, 5 * 60 * 1000);
  
  if (typeof logsInterval.unref === 'function') {
    logsInterval.unref();
  }

  // Refresh the org_user_sessions materialized view every 5 minutes.
  // This keeps the view current for listActiveSessions RBAC queries.
  setTimeout(() => {
    refreshOrgUserSessionsView().catch(() => undefined);
  }, 30 * 1000); // Initial refresh after 30 seconds (let app stabilize first)
  const viewRefreshInterval = setInterval(() => {
    refreshOrgUserSessionsView().catch(() => undefined);
  }, VIEW_REFRESH_INTERVAL_MS);
  if (typeof viewRefreshInterval.unref === 'function') {
    viewRefreshInterval.unref();
  }
  
  logger.info('Session cleanup scheduler started (sessions: hourly, logs: daily, view refresh: 5min)');
};
