import { pool } from '../db/db';
import logger from '../utils/logger';

/**
 * Background job to clean up old session logs
 * This should be run periodically (e.g., daily via cron)
 * 
 * Retention policies:
 * - Session logs older than 90 days are deleted
 * - Audit logs older than 1 year are archived (if archive table exists)
 */

const SESSION_LOG_RETENTION_DAYS = Math.min(
  Math.max(Number(process.env.SESSION_LOG_RETENTION_DAYS) || 90, 7), // Min 7 days
  365 // Max 365 days
);
const AUDIT_LOG_RETENTION_DAYS = Math.min(
  Math.max(Number(process.env.AUDIT_LOG_RETENTION_DAYS) || 365, 30), // Min 30 days
  2555 // Max 7 years
);

interface CleanupResult {
  sessionLogsDeleted: number;
  auditLogsDeleted: number;
  expiredSessionsCleaned: number;
}

/**
 * Clean up old session logs based on retention policy
 * Uses batched deletes to prevent long-running locks on large tables.
 */
export async function cleanupOldSessionLogs(): Promise<number> {
  const BATCH_SIZE = 10_000;
  let totalDeleted = 0;
  let hasMore = true;

  while (hasMore) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(
        `DELETE FROM user_session_logs 
         WHERE id IN (
           SELECT id FROM user_session_logs 
           WHERE created_at < now() - interval '${SESSION_LOG_RETENTION_DAYS} days'
           LIMIT ${BATCH_SIZE}
         )
         RETURNING id`,
        []
      );

      const deleted = result.rowCount ?? 0;
      await client.query('COMMIT');
      totalDeleted += deleted;

      if (deleted < BATCH_SIZE) {
        hasMore = false;
      } else {
        logger.info({ batchDeleted: deleted, totalDeleted }, 'Session logs batch deleted, continuing...');
      }
    } catch (err: any) {
      await client.query('ROLLBACK');
      logger.error({ err: err.message }, 'Failed to cleanup old session logs batch');
      throw err;
    } finally {
      client.release();
    }
  }

  if (totalDeleted > 0) {
    logger.info({ 
      totalDeleted, 
      retentionDays: SESSION_LOG_RETENTION_DAYS 
    }, 'Old session logs cleaned up');
  }

  return totalDeleted;
}

/**
 * Clean up old audit logs based on retention policy
 * Uses batched deletes to prevent long-running locks on large tables.
 */
export async function cleanupOldAuditLogs(): Promise<number> {
  const BATCH_SIZE = 10_000;
  let totalDeleted = 0;
  let hasMore = true;

  while (hasMore) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(
        `DELETE FROM audit_logs 
         WHERE id IN (
           SELECT id FROM audit_logs 
           WHERE created_at < now() - interval '${AUDIT_LOG_RETENTION_DAYS} days'
           LIMIT ${BATCH_SIZE}
         )
         RETURNING id`,
        []
      );

      const deleted = result.rowCount ?? 0;
      await client.query('COMMIT');
      totalDeleted += deleted;

      if (deleted < BATCH_SIZE) {
        hasMore = false;
      } else {
        logger.info({ batchDeleted: deleted, totalDeleted }, 'Audit logs batch deleted, continuing...');
      }
    } catch (err: any) {
      await client.query('ROLLBACK');
      logger.error({ err: err.message }, 'Failed to cleanup old audit logs batch');
      throw err;
    } finally {
      client.release();
    }
  }

  if (totalDeleted > 0) {
    logger.info({ 
      totalDeleted, 
      retentionDays: AUDIT_LOG_RETENTION_DAYS 
    }, 'Old audit logs cleaned up');
  }

  return totalDeleted;
}

/**
 * Clean up old email logs (30 days retention)
 * Uses batched deletes to prevent long-running locks on large tables.
 */
export async function cleanupOldEmailLogs(): Promise<number> {
  const EMAIL_RETENTION_DAYS = 30;
  const BATCH_SIZE = 10_000;
  let totalDeleted = 0;
  let hasMore = true;

  while (hasMore) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(
        `DELETE FROM email_logs 
         WHERE id IN (
           SELECT id FROM email_logs 
           WHERE created_at < now() - interval '${EMAIL_RETENTION_DAYS} days'
           AND status IN ('sent', 'failed')
           LIMIT ${BATCH_SIZE}
         )
         RETURNING id`,
        []
      );

      const deleted = result.rowCount ?? 0;
      await client.query('COMMIT');
      totalDeleted += deleted;

      if (deleted < BATCH_SIZE) {
        hasMore = false;
      } else {
        logger.info({ batchDeleted: deleted, totalDeleted }, 'Email logs batch deleted, continuing...');
      }
    } catch (err: any) {
      await client.query('ROLLBACK');
      logger.error({ err: err.message }, 'Failed to cleanup old email logs batch');
      throw err;
    } finally {
      client.release();
    }
  }

  if (totalDeleted > 0) {
    logger.info({ 
      totalDeleted, 
      retentionDays: EMAIL_RETENTION_DAYS 
    }, 'Old email logs cleaned up');
  }

  return totalDeleted;
}

/**
 * Clean up expired invitations
 * Uses batched deletes to prevent long-running locks on large tables.
 */
export async function cleanupExpiredInvitations(): Promise<number> {
  const BATCH_SIZE = 10_000;
  let totalDeleted = 0;
  let hasMore = true;

  while (hasMore) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const result = await client.query(
        `DELETE FROM invitations 
         WHERE id IN (
           SELECT id FROM invitations 
           WHERE status = 'expired' 
           AND expires_at < now() - interval '7 days'
           LIMIT ${BATCH_SIZE}
         )
         RETURNING id`
      );

      const deleted = result.rowCount ?? 0;
      await client.query('COMMIT');
      totalDeleted += deleted;

      if (deleted < BATCH_SIZE) {
        hasMore = false;
      } else {
        logger.info({ batchDeleted: deleted, totalDeleted }, 'Expired invitations batch deleted, continuing...');
      }
    } catch (err: any) {
      await client.query('ROLLBACK');
      logger.error({ err: err.message }, 'Failed to cleanup expired invitations batch');
      throw err;
    } finally {
      client.release();
    }
  }

  if (totalDeleted > 0) {
    logger.info({ totalDeleted }, 'Expired invitations cleaned up');
  }

  return totalDeleted;
}

/**
 * Main cleanup function that runs all cleanup tasks
 */
export async function runAllCleanupJobs(): Promise<CleanupResult> {
  const startTime = Date.now();
  logger.info('Starting cleanup jobs...');

  try {
    const [sessionLogsDeleted, auditLogsDeleted, expiredInvitations] = await Promise.all([
      cleanupOldSessionLogs().catch(err => {
        logger.error({ err }, 'Session logs cleanup failed');
        return 0;
      }),
      cleanupOldAuditLogs().catch(err => {
        logger.error({ err }, 'Audit logs cleanup failed');
        return 0;
      }),
      cleanupExpiredInvitations().catch(err => {
        logger.error({ err }, 'Expired invitations cleanup failed');
        return 0;
      }),
    ]);

    // Run email cleanup silently (less critical)
    cleanupOldEmailLogs().catch(() => {});

    const duration = Date.now() - startTime;
    const result = {
      sessionLogsDeleted,
      auditLogsDeleted,
      expiredSessionsCleaned: expiredInvitations,
    };

    logger.info({ 
      ...result, 
      durationMs: duration 
    }, 'Cleanup jobs completed');

    return result;
  } catch (err: any) {
    logger.error({ err: err.message, durationMs: Date.now() - startTime }, 'Cleanup jobs failed');
    throw err;
  }
}

// If called directly from CLI (CommonJS only - ES modules use import.meta.url)
if (typeof require !== 'undefined' && require.main === module) {
  runAllCleanupJobs()
    .then(result => {
      console.log('Cleanup completed:', result);
      process.exit(0);
    })
    .catch(err => {
      console.error('Cleanup failed:', err);
      process.exit(1);
    });
}
