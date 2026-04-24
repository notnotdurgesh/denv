import type { Request, Response, NextFunction } from 'express';
import { redis } from './redisClient';
import { query } from '../db/db';
import logger from './logger';

// ─────────────────────────────────────────────────────────────────────────────
// Health Check Types
// ─────────────────────────────────────────────────────────────────────────────

export interface HealthCheckResult {
  status: 'healthy' | 'unhealthy' | 'degraded';
  timestamp: string;
  uptime: number;
  checks: {
    [key: string]: {
      status: 'pass' | 'fail' | 'warn';
      latencyMs?: number;
      message?: string;
      details?: any;
    };
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Health Check Functions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Check database connectivity
 */
async function checkDatabase(): Promise<HealthCheckResult['checks']['database']> {
  const start = Date.now();
  try {
    const result = await query('SELECT 1 as check, now() as timestamp');
    const latencyMs = Date.now() - start;
    
    return {
      status: latencyMs > 1000 ? 'warn' : 'pass',
      latencyMs,
      message: 'Database connection OK',
      details: {
        timestamp: result.rows[0]?.timestamp,
      },
    };
  } catch (err: any) {
    return {
      status: 'fail',
      latencyMs: Date.now() - start,
      message: err.message,
    };
  }
}

/**
 * Check Redis connectivity
 */
async function checkRedis(): Promise<HealthCheckResult['checks']['redis']> {
  const start = Date.now();
  try {
    if (!redis.isOpen) {
      return {
        status: 'fail',
        latencyMs: Date.now() - start,
        message: 'Redis client not connected',
      };
    }
    
    await redis.ping();
    const latencyMs = Date.now() - start;
    
    return {
      status: latencyMs > 500 ? 'warn' : 'pass',
      latencyMs,
      message: 'Redis connection OK',
    };
  } catch (err: any) {
    return {
      status: 'fail',
      latencyMs: Date.now() - start,
      message: err.message,
    };
  }
}

/**
 * Check disk space (logs directory)
 */
async function checkDiskSpace(): Promise<HealthCheckResult['checks']['disk']> {
  // Note: Bun doesn't have fs.statfs, so we'll do a simple check
  // In production, you'd use a proper disk space check
  return {
    status: 'pass',
    message: 'Disk space check not implemented in Bun',
  };
}

/**
 * Check memory usage
 */
function checkMemory(): HealthCheckResult['checks']['memory'] {
  const usage = process.memoryUsage();
  const heapUsedMB = Math.round(usage.heapUsed / 1024 / 1024);
  const heapTotalMB = Math.round(usage.heapTotal / 1024 / 1024);
  const bunHeapSnapshotSkew = usage.heapUsed > usage.heapTotal;
  // Bun can occasionally report heapUsed > heapTotal in instantaneous snapshots.
  // Clamp denominator to avoid false "fail" readiness states.
  const stableHeapTotal = Math.max(usage.heapTotal, usage.heapUsed, 1);
  const heapPercent = Math.round((usage.heapUsed / stableHeapTotal) * 100);
  
  let status: 'pass' | 'warn' | 'fail' = 'pass';
  if (bunHeapSnapshotSkew) {
    status = 'warn';
  } else if (heapPercent > 90) {
    status = 'fail';
  } else if (heapPercent > 75) {
    status = 'warn';
  }
  
  return {
    status,
    message: `Heap: ${heapUsedMB}MB / ${heapTotalMB}MB (${heapPercent}%)`,
    details: {
      heapUsed: usage.heapUsed,
      heapTotal: usage.heapTotal,
      heapPercent,
      bunHeapSnapshotSkew,
      rss: usage.rss,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Health Check Handlers
// ─────────────────────────────────────────────────────────────────────────────

// Server start time for uptime calculation
const serverStartTime = Date.now();

/**
 * Basic liveness probe - just checks if the server is running
 * Used by orchestrators (Kubernetes) to know if the container is alive
 */
export function livenessHandler(req: Request, res: Response) {
  res.json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
  });
}

/**
 * Readiness probe - checks if the server can handle requests
 * Used by orchestrators to know if the server should receive traffic
 * 
 * This performs deeper checks (DB, Redis) to ensure dependencies are available
 */
export async function readinessHandler(req: Request, res: Response) {
  const result: HealthCheckResult = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: Math.floor((Date.now() - serverStartTime) / 1000),
    checks: {},
  };

  // Run all checks in parallel
  const [dbCheck, redisCheck, diskCheck, memoryCheck] = await Promise.all([
    checkDatabase(),
    checkRedis(),
    checkDiskSpace(),
    Promise.resolve(checkMemory()),
  ]);

  result.checks.database = dbCheck;
  result.checks.redis = redisCheck;
  result.checks.disk = diskCheck;
  result.checks.memory = memoryCheck;

  // Determine overall status
  const hasFailure = Object.values(result.checks).some(c => c.status === 'fail');
  const hasWarning = Object.values(result.checks).some(c => c.status === 'warn');
  
  if (hasFailure) {
    result.status = 'unhealthy';
  } else if (hasWarning) {
    result.status = 'degraded';
  }

  // Set appropriate HTTP status code
  const statusCode = result.status === 'healthy' ? 200 : 
                     result.status === 'degraded' ? 200 : 503;
  
  res.status(statusCode).json(result);
}

/**
 * Full health check - detailed diagnostics for monitoring systems
 */
export async function fullHealthHandler(req: Request, res: Response) {
  const result: HealthCheckResult = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: Math.floor((Date.now() - serverStartTime) / 1000),
    checks: {},
  };

  // Run all checks in parallel
  const [dbCheck, redisCheck, diskCheck, memoryCheck] = await Promise.all([
    checkDatabase(),
    checkRedis(),
    checkDiskSpace(),
    Promise.resolve(checkMemory()),
  ]);

  result.checks.database = dbCheck;
  result.checks.redis = redisCheck;
  result.checks.disk = diskCheck;
  result.checks.memory = memoryCheck;

  // Add additional system info
  result.checks.system = {
    status: 'pass',
    message: process.platform,
    details: {
      nodeVersion: process.version,
      pid: process.pid,
      env: process.env.NODE_ENV,
    },
  };

  // Determine overall status
  const hasFailure = Object.values(result.checks).some(c => c.status === 'fail');
  const hasWarning = Object.values(result.checks).some(c => c.status === 'warn');
  
  if (hasFailure) {
    result.status = 'unhealthy';
  } else if (hasWarning) {
    result.status = 'degraded';
  }

  const statusCode = result.status === 'healthy' ? 200 : 
                     result.status === 'degraded' ? 200 : 503;
  
  res.status(statusCode).json(result);
}

// ────────────────────────────────────────────────────────────���────────────────
// Error Rate Tracking
// ─────────────────────────────────────────────────────────────────────────────

interface ErrorRateWindow {
  timestamp: number;
  count: number;
}

const errorRateWindows: ErrorRateWindow[] = [];
const ERROR_RATE_WINDOW_MS = 60 * 1000; // 1 minute window
const ERROR_RATE_MAX_PER_MINUTE = 100; // Alert threshold
const ERROR_RATE_MAX_WINDOWS = 1000; // PERF-06 FIX: Cap array size to prevent unbounded memory growth

/**
 * Record an error for rate tracking
 */
export function recordError(endpoint: string, statusCode: number) {
  const now = Date.now();

  // Add new window entry
  errorRateWindows.push({ timestamp: now, count: 1 });

  // PERF-06 FIX: Cap array size to prevent unbounded memory growth
  if (errorRateWindows.length > ERROR_RATE_MAX_WINDOWS) {
    errorRateWindows.shift();
  }

  // Clean up old windows
  const cutoff = now - ERROR_RATE_WINDOW_MS;
  while (errorRateWindows.length > 0 && (errorRateWindows[0]?.timestamp ?? 0) < cutoff) {
    errorRateWindows.shift();
  }

  // Log warning if rate is high
  const totalErrors = errorRateWindows.reduce((sum, w) => sum + w.count, 0);
  if (totalErrors > ERROR_RATE_MAX_PER_MINUTE) {
    logger.warn(
      { endpoint, statusCode, errorsPerMinute: totalErrors },
      'High error rate detected'
    );
  }
}

/**
 * Get current error rate
 */
export function getErrorRate(): { errorsPerMinute: number; isHigh: boolean } {
  const now = Date.now();
  const cutoff = now - ERROR_RATE_WINDOW_MS;
  
  const totalErrors = errorRateWindows
    .filter(w => w.timestamp >= cutoff)
    .reduce((sum, w) => sum + w.count, 0);
  
  return {
    errorsPerMinute: totalErrors,
    isHigh: totalErrors > ERROR_RATE_MAX_PER_MINUTE,
  };
}

/**
 * Error rate handler for monitoring systems
 */
export function errorRateHandler(req: Request, res: Response) {
  const rate = getErrorRate();
  
  res.json({
    errorsPerMinute: rate.errorsPerMinute,
    threshold: ERROR_RATE_MAX_PER_MINUTE,
    status: rate.isHigh ? 'high' : 'normal',
    timestamp: new Date().toISOString(),
  });
}
