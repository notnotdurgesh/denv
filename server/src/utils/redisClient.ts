import { createClient } from 'redis';
import logger from './logger';
import { redisOperationDuration } from './metrics';

const REDIS_URL = process.env.SESSION_REDIS_URL || process.env.REDIS_URL || 'redis://localhost:6379';

// MIN-06 FIX: Redact credentials from URL before any logging call.
function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.username) u.username = '***';
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return '[invalid-redis-url]';
  }
}

const redisClient = createClient({ url: REDIS_URL });
let isConnecting = false;

redisClient.on('error', (err) => {
  // MIN-02 FIX: More explicit error categorization - alert on connection failures
  const errorMsg = err?.message || String(err);
  if (errorMsg.includes('ECONNREFUSED') || errorMsg.includes('connect') || errorMsg.includes('ETIMEDOUT')) {
    logger.error({ err: errorMsg }, 'Redis connection failure - sessions will fall back to database');
  } else {
    logger.error({ err: errorMsg }, 'Redis client error');
  }
});
redisClient.on('connect', () => {
  logger.info({ url: redactUrl(REDIS_URL) }, 'Redis client connecting');
});
redisClient.on('ready', () => {
  logger.info('Redis client ready');
});
redisClient.on('reconnecting', () => {
  logger.info('Redis client reconnecting...');
});
redisClient.on('end', () => {
  logger.warn('Redis client connection ended');
});

export async function connectRedis() {
  if (process.env.NODE_ENV === 'test') {
    return;
  }

  if (redisClient.isOpen || isConnecting) {
    return;
  }

  isConnecting = true;
  try {
    await redisClient.connect();
  } catch (err: any) {
    logger.warn({ err: err?.message || err }, 'Failed to connect to Redis; session cache disabled');
  } finally {
    isConnecting = false;
  }
}

export const redis = redisClient;

// ─────────────────────────────────────────────────────────────────────────────
// Redis Metrics Wrapper
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Wrap Redis operations with metrics tracking
 */
export async function withRedisMetrics<T>(
  operation: string,
  fn: () => Promise<T>
): Promise<T> {
  const start = process.hrtime.bigint();
  
  try {
    const result = await fn();
    const duration = Number(process.hrtime.bigint() - start) / 1_000_000_000; // seconds
    
    redisOperationDuration.observe({ operation, status: 'success' }, duration);
    
    return result;
  } catch (err: any) {
    const duration = Number(process.hrtime.bigint() - start) / 1_000_000_000;
    
    redisOperationDuration.observe({ operation, status: 'error' }, duration);
    
    throw err;
  }
}
