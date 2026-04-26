import { redis, connectRedis } from './redisClient';
import logger from './logger';

const SECRET_CACHE_TTL_SECONDS = Number(process.env.SECRET_CACHE_TTL_SECONDS) || 300; // 5 minutes
const SECRET_CACHE_PREFIX = 'denv:secretenv:';

export type CachedSecretRow = {
  id: string;
  project_id: string;
  user_id: string | null;
  environment: string;
  branch: string | null;
  type: string;
  key: string;
  encrypted_value: any;
  metadata: any;
  can_view: boolean;
  created_by: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
};

function cacheKey(projectId: string, cacheKeyEnv: string) {
  return `${SECRET_CACHE_PREFIX}${projectId}:${cacheKeyEnv}`;
}

export async function getCachedSecretRows(projectId: string, cacheKeyEnv: string): Promise<CachedSecretRow[] | null> {
  try {
    await connectRedis();
    if (!redis.isOpen) return null;
    const payload = await redis.get(cacheKey(projectId, cacheKeyEnv));
    if (!payload) return null;
    return JSON.parse(payload) as CachedSecretRow[];
  } catch (err: any) {
    logger.warn({ err: err.message, projectId, cacheKeyEnv }, 'Secret cache read failed, falling back to database');
    return null;
  }
}

export async function setCachedSecretRows(projectId: string, cacheKeyEnv: string, rows: CachedSecretRow[]) {
  try {
    await connectRedis();
    if (!redis.isOpen) return;
    await redis.set(cacheKey(projectId, cacheKeyEnv), JSON.stringify(rows), {
      EX: SECRET_CACHE_TTL_SECONDS,
    });
  } catch (err: any) {
    logger.warn({ err: err.message, projectId, cacheKeyEnv }, 'Secret cache write failed');
  }
}

export async function invalidateSecretCache(projectId: string, cacheKeys: string | string[]) {
  const keyList = Array.isArray(cacheKeys) ? cacheKeys : [cacheKeys];
  try {
    await connectRedis();
    if (!redis.isOpen) return;
    const keys = keyList.map((key) => cacheKey(projectId, key));
    if (keys.length === 0) return;
    await redis.del(keys as [string, ...string[]]);
  } catch (err: any) {
    logger.warn({ err: err.message, projectId, cacheKeys }, 'Secret cache invalidation failed');
  }
}
