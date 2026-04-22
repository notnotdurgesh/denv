import { createClient } from 'redis';
import logger from './logger';

const REDIS_URL = process.env.SESSION_REDIS_URL || process.env.REDIS_URL || 'redis://localhost:6379';

const redisClient = createClient({ url: REDIS_URL });
let isConnecting = false;

redisClient.on('error', (err) => {
  logger.error({ err: err?.message || err }, 'Redis client error');
});
redisClient.on('connect', () => {
  logger.info({ url: REDIS_URL }, 'Redis client connecting');
});
redisClient.on('ready', () => {
  logger.info('Redis client ready');
});

export async function connectRedis() {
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
