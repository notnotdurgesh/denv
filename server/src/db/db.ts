import type { PoolClient } from "pg";
import { Pool } from "pg";
import crypto from "crypto";
import logger from "../utils/logger";
import { dbQueryDuration, dbQueryTotal } from "../utils/metrics";

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    // SECURITY: No password fallback — if DB_PASSWORD is missing, the connection
    // will fail with a clear auth error rather than using a well-known default.
    `postgresql://${process.env.DB_USER || process.env.POSTGRES_USER || 'denv'}:${process.env.DB_PASSWORD || process.env.POSTGRES_PASSWORD || ''}@${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || '5432'}/${process.env.DB_NAME || process.env.POSTGRES_DB || 'denv'}` as string,
  // PERF-04 FIX: Configure connection pool limits from env vars to prevent
  // connection exhaustion under load with long-running transactions.
  max: Number(process.env.DB_POOL_MAX) || 20,
  idleTimeoutMillis: Number(process.env.DB_POOL_IDLE_TIMEOUT_MS) || 30000, // 30 seconds
  connectionTimeoutMillis: Number(process.env.DB_POOL_CONNECTION_TIMEOUT_MS) || 10000, // 10 seconds
});

// Determine query type from SQL command
function getQueryType(sql: string): 'select' | 'insert' | 'update' | 'delete' | 'other' {
  const trimmed = sql.trim().toLowerCase();
  if (trimmed.startsWith('select')) return 'select';
  if (trimmed.startsWith('insert')) return 'insert';
  if (trimmed.startsWith('update')) return 'update';
  if (trimmed.startsWith('delete')) return 'delete';
  return 'other';
}

// Extract table name from SQL (simple heuristic)
function getTableName(sql: string): string {
  const match = sql.match(/(?:from|into|update)\s+(\w+)/i);
  return match?.[1] ?? 'unknown';
}

/**
 * Standard query function with metrics and logging
 * Use this for all database operations - never use pool.query directly
 */
export const query = async (text: string, params?: any[], options?: { client?: PoolClient }) => {
  const start = process.hrtime.bigint();
  const queryType = getQueryType(text);
  const table = getTableName(text);
  
  // Use provided client or get one from pool
  const client = options?.client || pool;
  
  try {
    const res = await client.query(text, params);
    const duration = Number(process.hrtime.bigint() - start) / 1_000_000; // ms
    const durationSeconds = duration / 1000;

    // Record metrics (only if using the main pool, not a transaction client)
    if (!options?.client) {
      dbQueryDuration.observe({ query_type: queryType, table }, durationSeconds);
      dbQueryTotal.inc({ query_type: queryType, table, status: 'success' });
    }

    if (duration > 100) {
      logger.warn(
        { durationMs: duration.toFixed(2), query: text.substring(0, 100), queryType, table },
        "Slow query detected",
      );
    } else {
      logger.debug(
        { durationMs: duration.toFixed(2), query: text.substring(0, 50), queryType, table },
        "Database query executed",
      );
    }

    return res;
  } catch (err: any) {
    // Record error metric
    if (!options?.client) {
      dbQueryTotal.inc({ query_type: queryType, table, status: 'error' });
    }
    
    logger.error(
      { err: err.message, query: text.substring(0, 100), queryType, table },
      "Database query failed",
    );
    throw err;
  }
};

/**
 * Execute a function within a database transaction
 * Automatically handles commit/rollback
 * 
 * @example
 * await withTransaction(async (client) => {
 *   await query('INSERT INTO ...', [...], { client });
 *   await query('UPDATE ...', [...], { client });
 * });
 */
export const withTransaction = async <T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> => {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err: err.message }, 'Transaction rolled back');
    throw err;
  } finally {
    client.release();
  }
};

/**
 * Get a client for manual transaction control
 * Must be manually released after use
 */
export const getClient = async (): Promise<PoolClient> => {
  return pool.connect();
};

// Export pool for connection management
export { pool };

export function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// Audit log integrity: Compute hash for chain verification
function computeAuditHash(
  prevHash: string,
  action: string,
  timestamp: string,
  userId: string | null,
  metadata: any
): string {
  const data = prevHash + action + timestamp + (userId || '') + JSON.stringify(metadata);
  return crypto.createHash('sha256').update(data).digest('hex');
}

// Get the last audit log hash for chaining
async function getLastAuditHash(): Promise<string> {
  try {
    const result = await query(
      'SELECT entry_hash FROM audit_logs ORDER BY created_at DESC LIMIT 1'
    );
    return result.rows[0]?.entry_hash || 'genesis';
  } catch {
    return 'genesis';
  }
}

export const logAudit = async (
  userId: string | null,
  projectId: string | null,
  action: string,
  metadata?: any,
  options?: { 
    /** If true, waits for audit log to be written before returning */
    waitForWrite?: boolean;
    /** Request ID for distributed tracing correlation */
    requestId?: string;
  },
) => {
  // ZERO-TRUST-03 FIX: Do NOT store secret key names in the details column.
  // Audit log readers (non-admins) see the details field; storing raw key names
  // would leak sensitive secret metadata to anyone with audit log access.
  // Only store an explicitly provided details string; full metadata is in JSONB.
  const details =
    typeof metadata?.details === "string"
      ? metadata.details
      : null;

  const timestamp = new Date().toISOString();

  // Add request ID to metadata for tracing
  const enrichedMetadata = {
    ...metadata,
    requestId: options?.requestId || 'unknown',
    timestamp,
  };

  const insertAuditLog = async (): Promise<void> => {
    try {
      // Get previous hash for chain integrity
      const prevHash = await getLastAuditHash();
      const entryHash = computeAuditHash(prevHash, action, timestamp, userId, enrichedMetadata);

      await query(
        `INSERT INTO audit_logs 
         (user_id, project_id, action, details, metadata, prev_hash, entry_hash) 
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          userId,
          projectId,
          action,
          details,
          JSON.stringify(enrichedMetadata),
          prevHash,
          entryHash,
        ],
      );
      logger.debug({ userId, projectId, action, requestId: options?.requestId }, 'Audit log written with integrity hash');
    } catch (err) {
      // Log to stderr for visibility even if logger fails
      console.error('FATAL: Audit log write failed:', err);
      logger.error({ err, userId, projectId, action }, 'Audit log write failed - DATA LOSS RISK');
    }
  };

  // If waitForWrite is true, await the write (for critical operations)
  if (options?.waitForWrite) {
    await insertAuditLog();
    return;
  }

  // Default: fire-and-forget but with error handling
  // This maintains backward compatibility while ensuring errors are logged
  insertAuditLog();
};

// Verify audit log integrity by checking hash chain
export const verifyAuditIntegrity = async (): Promise<{ valid: boolean; brokenAt?: number; total: number }> => {
  try {
    const result = await query(
      'SELECT id, action, metadata, prev_hash, entry_hash, created_at FROM audit_logs ORDER BY created_at ASC'
    );

    let prevHash = 'genesis';
    for (let i = 0; i < result.rows.length; i++) {
      const row = result.rows[i];
      const metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
      const computedHash = computeAuditHash(
        row.prev_hash,
        row.action,
        metadata?.timestamp || row.created_at,
        row.user_id,
        metadata
      );

      if (computedHash !== row.entry_hash || row.prev_hash !== prevHash) {
        return { valid: false, brokenAt: i, total: result.rows.length };
      }
      prevHash = row.entry_hash;
    }

    return { valid: true, total: result.rows.length };
  } catch (err) {
    logger.error({ err }, 'Audit integrity verification failed');
    return { valid: false, total: 0 };
  }
};

export default pool;
