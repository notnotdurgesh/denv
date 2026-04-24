import crypto from 'crypto';
import { query, hashSessionToken } from '../db/db';
import logger from './logger';
import { redis, connectRedis } from './redisClient';

const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS) || 1000 * 60 * 60 * 24 * 14; // 14 days
const CLEANUP_INTERVAL_MS = Number(process.env.SESSION_CLEANUP_INTERVAL_MS) || 1000 * 60 * 60; // 1 hour
const REDIS_SESSION_PREFIX = 'synkrypt:session:';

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

  // 3. Delete all DB sessions for this user
  const result = await query('DELETE FROM user_sessions WHERE user_id = $1', [userId]);
  const deleted = result.rowCount ?? 0;
  logger.info({ userId, deleted }, 'All user sessions invalidated');
};

export const createSession = async (userId: string) => {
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

  await query(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
    [userId, tokenHash, expiresAt],
  );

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

  return token;
};

export const cleanupExpiredSessions = async () => {
  try {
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

export const startSessionCleanup = () => {
  cleanupExpiredSessions().catch(() => undefined);
  const interval = setInterval(() => {
    cleanupExpiredSessions().catch(() => undefined);
  }, CLEANUP_INTERVAL_MS);
  if (typeof interval.unref === 'function') {
    interval.unref();
  }
};
