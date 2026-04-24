import type { Request, Response, NextFunction } from 'express';
import logger from '../utils/logger';
import { dbQueryDuration, dbQueryTotal } from '../utils/metrics';

export interface ProfilerData {
  startTime: bigint;
  dbTime: bigint;
  queryCount: number;
}

/**
 * Profiler middleware for request performance tracking.
 * Tracks total request duration, database time, and query count.
 * Also records metrics to Prometheus.
 */
export const profilerMiddleware = (req: Request, res: Response, next: NextFunction) => {
  const startTime = process.hrtime.bigint();
  
  // Initialize profiling data for this request
  res.locals.profiler = {
    startTime,
    dbTime: BigInt(0),
    queryCount: 0,
  } as ProfilerData;

  // Listen for the response to finish
  res.on('finish', () => {
    const endTime = process.hrtime.bigint();
    const durationNs = endTime - startTime;
    const durationMs = Number(durationNs) / 1_000_000;
    
    const profiler = res.locals.profiler as ProfilerData;
    const dbTimeMs = Number(profiler.dbTime) / 1_000_000;

    // Get route pattern for metrics
    const route = (req.route?.path || req.path || 'unknown').replace(/\/:[^/]+/g, '/:param');

    // Record database metrics
    if (profiler.queryCount > 0) {
      dbQueryTotal.inc({ 
        query_type: 'total', 
        table: 'unknown',
        status: res.statusCode < 400 ? 'success' : 'error' 
      }, profiler.queryCount);
    }

    // Log the request summary with request ID
    logger.info({
      method: req.method,
      url: req.originalUrl,
      route,
      status: res.statusCode,
      requestId: req.id,
      durationMs: durationMs.toFixed(2),
      dbTimeMs: dbTimeMs.toFixed(2),
      queryCount: profiler.queryCount,
    }, `${req.method} ${req.originalUrl} - ${durationMs.toFixed(2)}ms`);
  });

  next();
};

/**
 * Track database query time - call this in your query wrapper
 */
export function trackDbQuery(table: string, queryType: 'select' | 'insert' | 'update' | 'delete' | 'other') {
  const start = process.hrtime.bigint();
  
  return {
    end: (res: any) => {
      const duration = Number(process.hrtime.bigint() - start) / 1_000_000_000; // seconds
      
      // Record to Prometheus
      dbQueryDuration.observe({ query_type: queryType, table }, duration);
      
      // Update profiler data if available
      // Note: This would need access to res.locals.profiler
    }
  };
}
