/**
 * SQL File Migration System
 * 
 * Automatically discovers and executes SQL files from the migrations folder.
 * Files are executed in alphabetical order (001_name.sql, 002_name.sql, etc.)
 * and tracked in the database to prevent re-running.
 */

import fs from 'fs';
import path from 'path';
import { query } from './db';
import logger from '../utils/logger';

// SQL migrations tracking table
const SQL_MIGRATION_TABLE = `
CREATE TABLE IF NOT EXISTS _sql_migrations (
  filename TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ DEFAULT now(),
  checksum TEXT NOT NULL
);
`;

/**
 * Initialize SQL migration tracking table
 */
export async function initSqlMigrations(): Promise<void> {
  await query(SQL_MIGRATION_TABLE);
  logger.info('SQL migration tracking table initialized');
}

/**
 * Calculate simple checksum of file content
 */
function calculateChecksum(content: string): string {
  // Simple hash - in production could use crypto
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return hash.toString(16);
}

/**
 * Parse filename to extract version and name
 * Format: 001_migration_name.sql
 */
function parseFilename(filename: string): { version: number; name: string } | null {
  const match = filename.match(/^(\d+)_(.+)\.sql$/);
  if (!match) return null;
  
  const versionStr = match[1];
  const nameStr = match[2];
  
  if (!versionStr || !nameStr) return null;
  
  const version = parseInt(versionStr, 10);
  const name = nameStr;
  
  return { version, name };
}

/**
 * Get list of already applied SQL migrations
 */
export async function getAppliedSqlMigrations(): Promise<{ filename: string; version: number; checksum: string }[]> {
  try {
    const result = await query(
      'SELECT filename, version, checksum FROM _sql_migrations ORDER BY version ASC'
    );
    return result.rows;
  } catch (err) {
    // Table might not exist yet
    return [];
  }
}

/**
 * Discover all SQL files in migrations folder
 */
function discoverSqlFiles(migrationsDir: string): { filename: string; version: number; name: string; filepath: string }[] {
  if (!fs.existsSync(migrationsDir)) {
    logger.warn({ migrationsDir }, 'Migrations directory does not exist');
    return [];
  }

  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .map(f => {
      const parsed = parseFilename(f);
      if (!parsed) {
        logger.warn({ filename: f }, 'Skipping invalid migration filename (expected format: 001_name.sql)');
        return null;
      }
      return {
        filename: f,
        version: parsed.version,
        name: parsed.name,
        filepath: path.join(migrationsDir, f)
      };
    })
    .filter((f): f is { filename: string; version: number; name: string; filepath: string } => f !== null)
    .sort((a, b) => a.version - b.version);

  return files;
}

/**
 * Run all pending SQL migrations from the migrations folder
 */
export async function runSqlMigrations(migrationsDir: string): Promise<number> {
  await initSqlMigrations();
  
  const appliedMigrations = await getAppliedSqlMigrations();
  const appliedMap = new Map(appliedMigrations.map(m => [m.filename, m]));
  
  const availableMigrations = discoverSqlFiles(migrationsDir);
  
  if (availableMigrations.length === 0) {
    logger.info('No SQL migration files found');
    return 0;
  }
  
  // Find pending migrations
  const pendingMigrations = availableMigrations.filter(m => !appliedMap.has(m.filename));
  
  if (pendingMigrations.length === 0) {
    logger.info({ total: availableMigrations.length }, 'All SQL migrations already applied');
    return 0;
  }
  
  logger.info({ 
    pending: pendingMigrations.length, 
    total: availableMigrations.length,
    alreadyApplied: appliedMigrations.length 
  }, 'Running pending SQL migrations');
  
  let appliedCount = 0;
  
  for (const migration of pendingMigrations) {
    try {
      logger.info({ 
        version: migration.version, 
        name: migration.name,
        filename: migration.filename 
      }, 'Applying SQL migration');
      
      // Read and execute SQL
      const sql = fs.readFileSync(migration.filepath, 'utf8');
      const checksum = calculateChecksum(sql);
      
      // Execute the migration
      await query(sql);
      
      // Record successful migration
      await query(
        `INSERT INTO _sql_migrations (filename, version, name, checksum) 
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (filename) DO UPDATE 
         SET applied_at = now(), checksum = EXCLUDED.checksum`,
        [migration.filename, migration.version, migration.name, checksum]
      );
      
      appliedCount++;
      logger.info({ 
        version: migration.version, 
        name: migration.name 
      }, 'SQL migration applied successfully');
      
    } catch (err: any) {
      logger.error({ 
        version: migration.version, 
        name: migration.name,
        filename: migration.filename,
        err: err.message 
      }, 'SQL migration failed');
      throw new Error(`SQL migration ${migration.filename} failed: ${err.message}`);
    }
  }
  
  return appliedCount;
}

/**
 * Get SQL migration status
 */
export async function getSqlMigrationStatus(migrationsDir: string): Promise<{
  appliedCount: number;
  availableCount: number;
  pendingCount: number;
  status: 'up-to-date' | 'pending' | 'error';
}> {
  try {
    const applied = await getAppliedSqlMigrations();
    const available = discoverSqlFiles(migrationsDir);
    const pending = available.filter(a => !applied.find(p => p.filename === a.filename));
    
    return {
      appliedCount: applied.length,
      availableCount: available.length,
      pendingCount: pending.length,
      status: pending.length === 0 ? 'up-to-date' : 'pending'
    };
  } catch (err: any) {
    return {
      appliedCount: 0,
      availableCount: 0,
      pendingCount: 0,
      status: 'error'
    };
  }
}
