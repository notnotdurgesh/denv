import express from 'express';
import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import authRoutes from './routes/authRoutes';
import userRoutes from './routes/userRoutes';
import projectRoutes from './routes/projectRoutes';
import auditLogsRoutes from './routes/auditRoutes';
import presetRoutes from './routes/accessPresetRoutes';
import userAssetRoutes from './routes/userAssetRoutes';
import organizationRoutes from './routes/organizationRoutes';
import invitationRoutes from './routes/invitationRoutes';
import ipAllowlistRoutes from './routes/ipAllowlistRoutes';
import secretTemplateRoutes from './routes/secretTemplateRoutes';
import secretAccessRequestRoutes from './routes/secretAccessRequestRoutes';
import auditLogExportRoutes from './routes/auditLogExportRoutes';
import accessReviewRoutes from './routes/accessReviewRoutes';
import sessionLogsRoutes from './routes/sessionLogsRoutes';
import rotationRoutes from './routes/rotationRoutes';
import { profilerMiddleware } from './middleware/profilerMiddleware';
import logger from './utils/logger';
import { requestIdMiddleware } from './utils/requestId';
import { metricsMiddleware, metricsHandler, metricsHealthHandler } from './utils/metrics';
import { tracingMiddleware } from './utils/tracing';
import { 
  livenessHandler, 
  readinessHandler, 
  fullHealthHandler,
  errorRateHandler,
  recordError,
} from './utils/health';

const app = express();

// Security Headers
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      // HARD-05 FIX: Add frame-ancestors: 'none' to prevent clickjacking attacks.
      // The app should never be embedded in an iframe.
      frameAncestors: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  // HARD-05 FIX: Also set X-Frame-Options: DENY for legacy browser support
  frameguard: { action: 'deny' },
}));

app.use(profilerMiddleware);

// ── Observability: Request ID, Tracing, Metrics ─────────────────────────────
app.use(requestIdMiddleware);
app.use(tracingMiddleware);
app.use(metricsMiddleware);

// ── CORS & CSRF ──────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowedOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';
  
  // 1. CORS Hardening: Reject requests from unauthorized origins
  if (origin) {
    if (origin === allowedOrigin) {
      res.header('Access-Control-Allow-Origin', origin);
      res.header('Access-Control-Allow-Credentials', 'true');
    } else {
      logger.warn({ origin, path: req.path }, 'CORS request blocked: Unauthorized origin');
      return res.status(403).json({ error: 'CORS policy: Unauthorized origin.' });
    }
  }

  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');

  if (req.method === 'OPTIONS') return res.sendStatus(204);

  // 2. CSRF Protection: For state-changing requests using cookies (Web UI),
  // we verify that the Origin/Referer matches the allowed domain.
  // Bearer auth (CLI) is inherently immune to CSRF and bypasses this check.
  const isStateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  const hasCookie = req.headers.cookie?.includes('denv_session');
  const hasAuthHeader = !!req.headers.authorization;

  if (isStateChanging && hasCookie && !hasAuthHeader) {
    const requestOrigin = req.headers.origin || (req.headers.referer ? new URL(req.headers.referer).origin : null);
    if (!requestOrigin || requestOrigin !== allowedOrigin) {
      logger.error({ method: req.method, path: req.path, origin: requestOrigin }, 'CSRF attack blocked');
      return res.status(403).json({ error: 'CSRF Protection: Unauthorized request origin.' });
    }
  }

  next();
});

// MED-02: Limit request body to 2 MB to prevent DoS via oversized payloads.
// The bulk upsert endpoint is the highest-risk target without this guard.
app.use(express.json({ limit: '2mb' }));

// ── Rate Limiting ─────────────────────────────────────────────────────────────

// MED-01: Strict limiter for authentication endpoints (brute-force protection).
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,                   // 20 attempts per window
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again in 15 minutes.' },
  skip: () => process.env.NODE_ENV === 'test',
});

// General API limiter — prevents hammering of expensive endpoints.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please slow down.' },
  skip: () => process.env.NODE_ENV === 'test',
});

// HARD-03 FIX: Stricter rate limiter for secret pull/run endpoints to prevent
// bulk data exfiltration. These endpoints return all accessible secrets in one
// response, so they need tighter limits than the general API.
// MED-02 FIX: Reduced from 30 to 10 requests per minute.
const secretPullLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 requests per minute (vs 300 for general API)
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many secret pull requests. Please slow down.' },
  skip: () => process.env.NODE_ENV === 'test',
});

// SEC-01: Rate limiter for rotation endpoints to prevent DoS
const rotationRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // 10 rotations per minute per user
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many rotation requests. Please slow down.' },
  skip: () => process.env.NODE_ENV === 'test',
});

// ── Routes ───────────────────────────────────────────────────────────────────

// Health check endpoints (liveness, readiness, full health)
app.get('/health', livenessHandler);
app.get('/health/ready', readinessHandler);
app.get('/health/live', livenessHandler);
app.get('/health/full', fullHealthHandler);

// Metrics endpoint for Prometheus scraping
app.get('/metrics', metricsHandler);
app.get('/metrics/health', metricsHealthHandler);

// Error rate tracking endpoint
app.get('/metrics/error-rate', errorRateHandler);

// Auth endpoints get the strict limiter
app.use('/auth/login', authLimiter);
app.use('/auth/login/mfa', authLimiter);
app.use('/auth/register', authLimiter);

// HARD-03 FIX: Apply stricter rate limiter to secret pull/run endpoints
app.use('/projects/:projectId/secrets/pull', secretPullLimiter);
app.use('/projects/:projectId/secrets/run', secretPullLimiter);

// SEC-01: Apply rate limiting to rotation endpoints
app.use('/projects/:projectId/secrets/:secretId/rotate', rotationRateLimiter);
app.use('/projects/:projectId/secrets/:secretId/rollback', rotationRateLimiter);
app.use('/projects/:projectId/secrets/rotate', rotationRateLimiter);

// Apply the general limiter to all API routes
app.use(apiLimiter);

app.use('/auth', authRoutes);
app.use('/users', userRoutes);
app.use('/projects', projectRoutes);
app.use('/audit-logs', auditLogsRoutes);
app.use('/access-presets', presetRoutes);
app.use('/user-assets', userAssetRoutes);
app.use('/orgs', organizationRoutes);
app.use('/invitations', invitationRoutes);
app.use('/projects/:projectId/ip-allowlist', ipAllowlistRoutes);
app.use('/projects/:projectId/secret-templates', secretTemplateRoutes);
app.use('/projects/:projectId/secret-requests', secretAccessRequestRoutes);
app.use('/projects/:projectId/audit-logs', auditLogExportRoutes);
app.use('/projects/:projectId/access-reviews', accessReviewRoutes);
app.use('/session-logs', sessionLogsRoutes);
app.use(rotationRoutes);

// ── Global Error Handler ─────────────────────────────────────────────────────
app.use((err: any, req: Request, res: Response, _next: any) => {
  // Record error for rate tracking
  recordError(req.path, res.statusCode || 500);

  logger.error({
    err: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
    requestId: req.id,
  }, 'Unhandled exception caught by global handler');

  res.status(500).json({ error: 'Internal server error.' });
});

export default app;
