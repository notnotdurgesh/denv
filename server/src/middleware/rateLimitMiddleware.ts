/**
 * Rate Limiting Middleware for Email Sending
 * Prevents abuse by limiting email sending frequency per user
 */

import rateLimit from 'express-rate-limit';
import { query } from '../db/db';
import logger from '../utils/logger';

/**
 * In-memory rate limiter for email sending
 * Limits: 10 emails per hour per user
 */
export const emailRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // 10 emails per hour
  message: {
    error: 'Too many email requests. Please try again later.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logger.warn({ ip: req.ip, userId: (req as any).user?.id }, 'Email rate limit exceeded');
    res.status(429).json({
      error: 'Too many email requests. Please try again later.',
      code: 'RATE_LIMIT_EXCEEDED',
    });
  },
});

/**
 * Database-backed rate limiter check
 * Checks email_logs table for recent sends
 */
export async function checkEmailRateLimit(userId: string): Promise<{ allowed: boolean; remaining: number; resetAt: Date | null }> {
  const timeWindowMinutes = 60;
  const maxEmails = 10;

  const result = await query(
    `SELECT COUNT(*) as count, MAX(created_at) as last_sent
     FROM email_logs
     WHERE sent_by = $1
     AND created_at > now() - interval '${timeWindowMinutes} minutes'
     AND status IN ('sent', 'pending')`,
    [userId]
  );

  const count = parseInt(result.rows[0].count);
  const remaining = Math.max(0, maxEmails - count);
  const allowed = count < maxEmails;

  // Calculate reset time (end of current window)
  const resetAt = new Date();
  resetAt.setMinutes(resetAt.getMinutes() + timeWindowMinutes);

  if (!allowed) {
    logger.warn({ userId, count, maxEmails }, 'Email rate limit exceeded (database check)');
  }

  return { allowed, remaining, resetAt };
}

/**
 * Middleware that combines in-memory and database rate limiting
 */
export async function emailRateLimitMiddleware(req: any, res: any, next: any) {
  const userId = req.user?.id;

  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { allowed, remaining, resetAt } = await checkEmailRateLimit(userId);

  if (!allowed) {
    return res.status(429).json({
      error: 'Too many email requests. Please try again later.',
      code: 'RATE_LIMIT_EXCEEDED',
      remaining,
      resetAt,
    });
  }

  // Add rate limit info to response headers
  res.setHeader('X-RateLimit-Limit', '10');
  res.setHeader('X-RateLimit-Remaining', remaining.toString());
  res.setHeader('X-RateLimit-Reset', resetAt?.getTime().toString() || '');

  next();
}

// ─────────────────────────────────────────────────────────────────────────────
// Sensitive Actions Rate Limiting
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Rate limiter for secret creation/upsert operations
 * Limits: 60 requests per minute per user per project
 */
export const secretUpsertRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  message: {
    error: 'Too many secret creation requests. Please slow down.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    const userId = (req as any).user?.id || req.ip;
    const projectId = req.params.projectId || 'unknown';
    return `${userId}:${projectId}:secret-upsert`;
  },
  handler: (req, res) => {
    logger.warn({ 
      ip: req.ip, 
      userId: (req as any).user?.id,
      projectId: req.params.projectId 
    }, 'Secret upsert rate limit exceeded');
    res.status(429).json({
      error: 'Too many secret creation requests. Please slow down.',
      code: 'RATE_LIMIT_EXCEEDED',
    });
  },
});

/**
 * Rate limiter for secret deletion operations
 * Limits: 30 requests per minute per user per project
 */
export const secretDeleteRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  message: {
    error: 'Too many secret deletion requests. Please slow down.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    const userId = (req as any).user?.id || req.ip;
    const projectId = req.params.projectId || 'unknown';
    return `${userId}:${projectId}:secret-delete`;
  },
  handler: (req, res) => {
    logger.warn({ 
      ip: req.ip, 
      userId: (req as any).user?.id,
      projectId: req.params.projectId 
    }, 'Secret delete rate limit exceeded');
    res.status(429).json({
      error: 'Too many secret deletion requests. Please slow down.',
      code: 'RATE_LIMIT_EXCEEDED',
    });
  },
});

/**
 * Rate limiter for secret access request approvals/denials
 * Limits: 30 requests per minute per user per project
 */
export const secretApprovalRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  message: {
    error: 'Too many approval requests. Please slow down.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    const userId = (req as any).user?.id || req.ip;
    const projectId = req.params.projectId || 'unknown';
    return `${userId}:${projectId}:secret-approval`;
  },
  handler: (req, res) => {
    logger.warn({ 
      ip: req.ip, 
      userId: (req as any).user?.id,
      projectId: req.params.projectId 
    }, 'Secret approval rate limit exceeded');
    res.status(429).json({
      error: 'Too many approval requests. Please slow down.',
      code: 'RATE_LIMIT_EXCEEDED',
    });
  },
});

/**
 * Rate limiter for bulk operations
 * Limits: 10 requests per minute per user per project
 */
export const bulkOperationRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  message: {
    error: 'Too many bulk operations. Please slow down.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    const userId = (req as any).user?.id || req.ip;
    const projectId = req.params.projectId || 'unknown';
    return `${userId}:${projectId}:bulk-ops`;
  },
  handler: (req, res) => {
    logger.warn({ 
      ip: req.ip, 
      userId: (req as any).user?.id,
      projectId: req.params.projectId 
    }, 'Bulk operation rate limit exceeded');
    res.status(429).json({
      error: 'Too many bulk operations. Please slow down.',
      code: 'RATE_LIMIT_EXCEEDED',
    });
  },
});

/**
 * Rate limiter for member management operations
 * Limits: 20 requests per minute per user per project
 */
export const memberManagementRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20,
  message: {
    error: 'Too many member management requests. Please slow down.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    const userId = (req as any).user?.id || req.ip;
    const projectId = req.params.projectId || 'unknown';
    return `${userId}:${projectId}:member-mgmt`;
  },
  handler: (req, res) => {
    logger.warn({ 
      ip: req.ip, 
      userId: (req as any).user?.id,
      projectId: req.params.projectId 
    }, 'Member management rate limit exceeded');
    res.status(429).json({
      error: 'Too many member management requests. Please slow down.',
      code: 'RATE_LIMIT_EXCEEDED',
    });
  },
});

/**
 * Rate limiter for IP allowlist modifications
 * Limits: 10 requests per minute per user per project
 */
export const ipAllowlistRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  message: {
    error: 'Too many IP allowlist modification requests. Please slow down.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    const userId = (req as any).user?.id || req.ip;
    const projectId = req.params.projectId || 'unknown';
    return `${userId}:${projectId}:ip-allowlist`;
  },
  handler: (req, res) => {
    logger.warn({ 
      ip: req.ip, 
      userId: (req as any).user?.id,
      projectId: req.params.projectId 
    }, 'IP allowlist rate limit exceeded');
    res.status(429).json({
      error: 'Too many IP allowlist modification requests. Please slow down.',
      code: 'RATE_LIMIT_EXCEEDED',
    });
  },
});
