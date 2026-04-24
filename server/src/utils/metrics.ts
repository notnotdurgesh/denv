import client from 'prom-client';

// ─────────────────────────────────────────────────────────────────────────────
// Prometheus Metrics Registry
// ─────────────────────────────────────────────────────────────────────────────

// Create a custom registry (instead of default to avoid duplicate metrics)
export const registry = new client.Registry();

// Add default Node.js metrics (CPU, memory, event loop, etc.)
client.collectDefaultMetrics({ register: registry, prefix: 'synkrypt_' });

// ─────────────────────────────────────────────────────────────────────────────
// Custom Metrics
// ─────────────────────────────────────────────────────────────────────────────

// HTTP request duration histogram (in seconds)
export const httpRequestDuration = new client.Histogram({
  name: 'synkrypt_http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

// HTTP request total counter
export const httpRequestTotal = new client.Counter({
  name: 'synkrypt_http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [registry],
});

// Active HTTP connections gauge
export const httpActiveRequests = new client.Gauge({
  name: 'synkrypt_http_active_requests',
  help: 'Number of active HTTP requests',
  registers: [registry],
});

// Database query duration histogram
export const dbQueryDuration = new client.Histogram({
  name: 'synkrypt_db_query_duration_seconds',
  help: 'Duration of database queries in seconds',
  labelNames: ['query_type', 'table'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [registry],
});

// Database query total counter
export const dbQueryTotal = new client.Counter({
  name: 'synkrypt_db_queries_total',
  help: 'Total number of database queries',
  labelNames: ['query_type', 'table', 'status'],
  registers: [registry],
});

// Redis operation duration histogram
export const redisOperationDuration = new client.Histogram({
  name: 'synkrypt_redis_operation_duration_seconds',
  help: 'Duration of Redis operations in seconds',
  labelNames: ['operation', 'status'],
  buckets: [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.025, 0.05],
  registers: [registry],
});

// Authentication attempts counter
export const authAttempts = new client.Counter({
  name: 'synkrypt_auth_attempts_total',
  help: 'Total authentication attempts',
  labelNames: ['method', 'status'], // method: login, mfa, register; status: success, failure
  registers: [registry],
});

// Session metrics
export const activeSessions = new client.Gauge({
  name: 'synkrypt_active_sessions',
  help: 'Number of active user sessions',
  registers: [registry],
});

// Error counter for tracking error rates
export const errorTotal = new client.Counter({
  name: 'synkrypt_errors_total',
  help: 'Total number of errors',
  labelNames: ['type', 'endpoint', 'status_code'],
  registers: [registry],
});

// Business metric: secrets accessed
export const secretsAccessed = new client.Counter({
  name: 'synkrypt_secrets_accessed_total',
  help: 'Total number of secret access operations',
  labelNames: ['project_id', 'action'], // action: read, write, delete
  registers: [registry],
});

// Business metric: projects created
export const projectsCreated = new client.Counter({
  name: 'synkrypt_projects_created_total',
  help: 'Total number of projects created',
  labelNames: ['org_id'],
  registers: [registry],
});

// ─────────────────────────────────────────────────────────────────────────────
// Metrics Middleware
// ─────────────────────────────────────────────────────────────────────────────

import type { Request, Response, NextFunction } from 'express';

/**
 * Express middleware to collect HTTP metrics.
 * Should be applied AFTER routing but BEFORE error handlers.
 */
export const metricsMiddleware = (req: Request, res: Response, next: NextFunction) => {
  // Increment active requests
  httpActiveRequests.inc();
  
  const startTime = process.hrtime.bigint();
  
  // Capture original end to measure duration
  const originalEnd = res.end.bind(res);
  (res as any).end = function(chunk?: any, encoding?: any, cb?: any) {
    const duration = Number(process.hrtime.bigint() - startTime) / 1_000_000_000; // Convert to seconds
    
    // Get route pattern (use path if route not matched, otherwise use route path)
    const route = (req.route?.path || req.path || 'unknown').replace(/\/:[^/]+/g, '/:param');
    
    // Record duration histogram
    httpRequestDuration.observe({ method: req.method, route, status_code: res.statusCode }, duration);
    
    // Increment request counter
    httpRequestTotal.inc({ method: req.method, route, status_code: res.statusCode });
    
    // Track errors (5xx and 4xx for client errors that might indicate issues)
    if (res.statusCode >= 500) {
      errorTotal.inc({ type: 'server_error', endpoint: route, status_code: res.statusCode });
    } else if (res.statusCode >= 400) {
      errorTotal.inc({ type: 'client_error', endpoint: route, status_code: res.statusCode });
    }
    
    // Decrement active requests
    httpActiveRequests.dec();
    
    // Restore original end and call it
    return originalEnd(chunk, encoding, cb);
  };
  
  next();
};

/**
 * Metrics endpoint handler - serves Prometheus-compatible metrics
 */
export async function metricsHandler(req: Request, res: Response) {
  res.set('Content-Type', registry.contentType);
  res.end(await registry.metrics());
}

/**
 * Health check metrics endpoint - basic health without full metrics export
 */
export async function metricsHealthHandler(req: Request, res: Response) {
  res.set('Content-Type', registry.contentType);
  const metric = await registry.getSingleMetric('process_uptime');
  const text = metric ? await registry.metrics() : 'synkrypt_process_uptime 0';
  res.end(text);
}