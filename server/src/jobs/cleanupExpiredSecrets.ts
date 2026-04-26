import { pool } from '../db/db';
import logger from '../utils/logger';

/**
 * Background job to clean up expired secrets
 * This should be run periodically (e.g., daily via cron)
 */
export async function cleanupExpiredSecrets() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Find all expired secrets
    const result = await client.query(
      `SELECT id, project_id, environment, key 
       FROM secrets 
       WHERE expires_at IS NOT NULL 
       AND expires_at < now()`
    );

    const expiredSecrets = result.rows;
    
    if (expiredSecrets.length === 0) {
      logger.info('No expired secrets found for cleanup');
      await client.query('ROLLBACK');
      return { cleaned: 0 };
    }

    logger.info({ count: expiredSecrets.length }, 'Found expired secrets for cleanup');

    // Delete expired secrets (cascade will handle secret_grants and secret_versions)
    const deleteResult = await client.query(
      `DELETE FROM secrets 
       WHERE id = ANY($1::uuid[])`,
      [expiredSecrets.map((s: any) => s.id)]
    );

    await client.query('COMMIT');

    logger.info({ 
      cleaned: deleteResult.rowCount,
      secrets: expiredSecrets.map((s: any) => ({ id: s.id, key: s.key, env: s.environment }))
    }, 'Expired secrets cleaned up successfully');

    return { cleaned: deleteResult.rowCount };
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err: err.message }, 'Failed to cleanup expired secrets');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Check if a secret is expired
 * This is used by API endpoints to filter out expired secrets
 */
export async function isSecretExpired(secretId: string): Promise<boolean> {
  try {
    const result = await pool.query(
      'SELECT expires_at FROM secrets WHERE id = $1',
      [secretId]
    );
    
    if (result.rows.length === 0) return false;
    
    const expiresAt = result.rows[0].expires_at;
    if (!expiresAt) return false;
    
    return new Date(expiresAt) < new Date();
  } catch (err) {
    logger.error({ err, secretId }, 'Failed to check secret expiration');
    return false;
  }
}
