import { redis, connectRedis } from './redisClient';
import logger from './logger';

const SECRET_CACHE_TTL_SECONDS = Number(process.env.SECRET_CACHE_TTL_SECONDS) || 300; // 5 minutes
const SECRET_CACHE_PREFIX = 'synkrypt:secretenv:';

export type CachedSecretRow = {
  id: string;
  project_id: string;
  user_id: string | null;
  environment: string;
  type: string;
  key: string;
  encrypted_value: any;
  metadata: any;
  can_view: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

function cacheKey(projectId: string, environment: string) {
  return `${SECRET_CACHE_PREFIX}${projectId}:${environment}`;
}

export async function getCachedSecretRows(projectId: string, environment: string): Promise<CachedSecretRow[] | null> {
  try {
    await connectRedis();
    if (!redis.isOpen) return null;
    const payload = await redis.get(cacheKey(projectId, environment));
    if (!payload) return null;
    return JSON.parse(payload) as CachedSecretRow[];
  } catch (err: any) {
    logger.warn({ err: err.message, projectId, environment }, 'Secret cache read failed, falling back to database');
    return null;
  }
}

export async function setCachedSecretRows(projectId: string, environment: string, rows: CachedSecretRow[]) {
  try {
    await connectRedis();
    if (!redis.isOpen) return;
    await redis.set(cacheKey(projectId, environment), JSON.stringify(rows), {
      EX: SECRET_CACHE_TTL_SECONDS,
    });
  } catch (err: any) {
    logger.warn({ err: err.message, projectId, environment }, 'Secret cache write failed');
  }
}

export async function invalidateSecretCache(projectId: string, environments: string | string[]) {
  const envList = Array.isArray(environments) ? environments : [environments];
  try {
    await connectRedis();
    if (!redis.isOpen) return;
    const keys = envList.map((env) => cacheKey(projectId, env));
    if (keys.length === 0) return;
    await redis.del(keys as [string, ...string[]]);
  } catch (err: any) {
    logger.warn({ err: err.message, projectId, environments }, 'Secret cache invalidation failed');
  }
}
