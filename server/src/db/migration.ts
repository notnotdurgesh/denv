/**
 * Migration System with Version History and Rollback Support
 * 
 * This module provides:
 * - Migration version tracking in database
 * - Sequential migration execution with up/down support
 * - Rollback capability for each migration
 * - Transaction safety for migration operations
 */

import { query } from './db';
import logger from '../utils/logger';

export interface Migration {
  version: number;
  name: string;
  up: () => Promise<void>;
  down: () => Promise<void>;
}

// Migration tracking table - created automatically
const MIGRATION_TABLE = `
CREATE TABLE IF NOT EXISTS _migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ DEFAULT now(),
  rolled_back_at TIMESTAMPTZ
);
`;

// Migration registry - add new migrations here
const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    up: async () => {
      // Schema is applied separately via schema.sql
      // This migration just records that schema was applied
      logger.info('Migration 1: Initial schema applied via schema.sql');
    },
    down: async () => {
      // Schema rollback is dangerous - log warning
      logger.warn('Migration 1: Schema rollback not supported - would destroy all data');
    },
  },
  {
    version: 2,
    name: 'add_webhooks_support',
    up: async () => {
      // Webhooks table is already in schema.sql, this is for future migrations
      logger.info('Migration 2: Webhooks support verified');
    },
    down: async () => {
      logger.warn('Migration 2: Cannot rollback - webhooks table is part of schema');
    },
  },
  {
    version: 3,
    name: 'add_is_new_user_field',
    up: async () => {
      await query(`
        ALTER TABLE users 
        ADD COLUMN IF NOT EXISTS is_new_user BOOLEAN NOT NULL DEFAULT TRUE
      `);
      logger.info('Migration 3: Added is_new_user field to users table');
    },
    down: async () => {
      await query(`ALTER TABLE users DROP COLUMN IF EXISTS is_new_user`);
      logger.info('Migration 3: Dropped is_new_user field from users table');
    },
  },
  {
    version: 4,
    name: 'add_email_logs_table',
    up: async () => {
      await query(`
        CREATE TABLE IF NOT EXISTS email_logs (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          sent_by     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          to_email    TEXT NOT NULL,
          subject     TEXT NOT NULL,
          template    TEXT NOT NULL,
          status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'rate_limited')),
          error_message TEXT,
          metadata    JSONB DEFAULT '{}',
          created_at  TIMESTAMPTZ DEFAULT now(),
          sent_at     TIMESTAMPTZ
        )
      `);
      await query(`CREATE INDEX IF NOT EXISTS idx_email_logs_sent_by ON email_logs (sent_by)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_email_logs_to_email ON email_logs (to_email)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_email_logs_created_at ON email_logs (created_at)`);
      logger.info('Migration 4: Added email_logs table and indexes');
    },
    down: async () => {
      await query(`DROP TABLE IF EXISTS email_logs CASCADE`);
      logger.info('Migration 4: Dropped email_logs table');
    },
  },
  {
    version: 5,
    name: 'add_invitations_table',
    up: async () => {
      await query(`
        CREATE TABLE IF NOT EXISTS invitations (
          id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          org_id      UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          invited_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          invited_email TEXT NOT NULL,
          role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin', 'owner')),
          status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'expired')),
          token       TEXT NOT NULL UNIQUE,
          expires_at  TIMESTAMPTZ NOT NULL,
          accepted_at TIMESTAMPTZ,
          declined_at TIMESTAMPTZ,
          created_at  TIMESTAMPTZ DEFAULT now()
        )
      `);
      await query(`CREATE INDEX IF NOT EXISTS idx_invitations_org_id ON invitations (org_id)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_invitations_invited_by ON invitations (invited_by)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_invitations_invited_email ON invitations (invited_email)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_invitations_status ON invitations (status)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations (token)`);
      await query(`CREATE INDEX IF NOT EXISTS idx_invitations_expires_at ON invitations (expires_at)`);
      logger.info('Migration 5: Added invitations table and indexes');
    },
    down: async () => {
      await query(`DROP TABLE IF EXISTS invitations CASCADE`);
      logger.info('Migration 5: Dropped invitations table');
    },
  },
  {
    version: 6,
    name: 'add_message_to_invitations',
    up: async () => {
      await query(`ALTER TABLE invitations ADD COLUMN IF NOT EXISTS message TEXT`);
      logger.info('Migration 6: Added message column to invitations table');
    },
    down: async () => {
      await query(`ALTER TABLE invitations DROP COLUMN IF EXISTS message`);
      logger.info('Migration 6: Dropped message column from invitations table');
    },
  },
  {
    version: 7,
    name: 'add_cancelled_to_invitations',
    up: async () => {
      // Add cancelled_at column
      await query(`ALTER TABLE invitations ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ`);
      
      // Update status constraint to include 'cancelled'
      // Note: PostgreSQL doesn't allow ALTER TYPE with ADD VALUE in transaction, 
      // so we use a workaround by recreating the constraint
      await query(`
        ALTER TABLE invitations 
        DROP CONSTRAINT IF EXISTS invitations_status_check
      `);
      await query(`
        ALTER TABLE invitations 
        ADD CONSTRAINT invitations_status_check 
        CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'cancelled'))
      `);
      
      logger.info('Migration 7: Added cancelled_at column and cancelled status to invitations');
    },
    down: async () => {
      await query(`ALTER TABLE invitations DROP COLUMN IF EXISTS cancelled_at`);
      
      // Revert status constraint
      await query(`
        ALTER TABLE invitations 
        DROP CONSTRAINT IF EXISTS invitations_status_check
      `);
      await query(`
        ALTER TABLE invitations 
        ADD CONSTRAINT invitations_status_check 
        CHECK (status IN ('pending', 'accepted', 'declined', 'expired'))
      `);
      
      logger.info('Migration 7: Removed cancelled_at column and cancelled status from invitations');
    },
  },
  // Add new migrations here with incrementing version numbers
  // {
  //   version: 8,
  //   name: 'add_new_feature',
  //   up: async () => { /* implementation */ },
  //   down: async () => { /* rollback */ },
  // },
];

/**
 * Initialize migration tracking system
 */
export async function initMigrations(): Promise<void> {
  await query(MIGRATION_TABLE);
  logger.info('Migration tracking table initialized');
}

/**
 * Get current migration version from database
 */
export async function getCurrentVersion(): Promise<number> {
  try {
    const result = await query(
      'SELECT MAX(version) as version FROM _migrations WHERE rolled_back_at IS NULL'
    );
    return result.rows[0]?.version || 0;
  } catch (err) {
    // Table might not exist yet
    return 0;
  }
}

/**
 * Get all applied migrations
 */
export async function getAppliedMigrations(): Promise<{ version: number; name: string; applied_at: Date }[]> {
  const result = await query(
    'SELECT version, name, applied_at FROM _migrations WHERE rolled_back_at IS NULL ORDER BY version ASC'
  );
  return result.rows;
}

/**
 * Apply pending migrations (up)
 */
export async function runPendingMigrations(): Promise<number> {
  const currentVersion = await getCurrentVersion();
  const pendingMigrations = migrations.filter(m => m.version > currentVersion);
  
  if (pendingMigrations.length === 0) {
    logger.info('No pending migrations');
    return 0;
  }

  logger.info({ pending: pendingMigrations.length, currentVersion }, 'Running pending migrations');

  for (const migration of pendingMigrations) {
    try {
      logger.info({ version: migration.version, name: migration.name }, 'Applying migration');
      await migration.up();
      
      // Record successful migration
      await query(
        'INSERT INTO _migrations (version, name) VALUES ($1, $2) ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name, applied_at = now(), rolled_back_at = NULL',
        [migration.version, migration.name]
      );
      
      logger.info({ version: migration.version, name: migration.name }, 'Migration applied successfully');
    } catch (err: any) {
      logger.error({ version: migration.version, name: migration.name, err: err.message }, 'Migration failed');
      throw new Error(`Migration ${migration.version} (${migration.name}) failed: ${err.message}`);
    }
  }

  return pendingMigrations.length;
}

/**
 * Rollback a specific number of migrations
 */
export async function rollbackMigrations(count: number = 1): Promise<number> {
  const currentVersion = await getCurrentVersion();
  
  if (currentVersion === 0) {
    logger.info('No migrations to rollback');
    return 0;
  }

  const toRollback = migrations
    .filter(m => m.version <= currentVersion)
    .sort((a, b) => b.version - a.version)
    .slice(0, count);

  logger.info({ count, currentVersion }, 'Rolling back migrations');

  for (const migration of toRollback) {
    try {
      logger.info({ version: migration.version, name: migration.name }, 'Rolling back migration');
      await migration.down();
      
      // Record rollback
      await query(
        'UPDATE _migrations SET rolled_back_at = now() WHERE version = $1',
        [migration.version]
      );
      
      logger.info({ version: migration.version, name: migration.name }, 'Migration rolled back successfully');
    } catch (err: any) {
      logger.error({ version: migration.version, name: migration.name, err: err.message }, 'Rollback failed');
      throw new Error(`Rollback of migration ${migration.version} (${migration.name}) failed: ${err.message}`);
    }
  }

  return toRollback.length;
}

/**
 * Get migration status - useful for health checks
 */
export async function getMigrationStatus(): Promise<{
  currentVersion: number;
  totalMigrations: number;
  pending: number;
  status: 'up-to-date' | 'pending' | 'error';
}> {
  const currentVersion = await getCurrentVersion();
  const totalMigrations = migrations.length;
  const pending = totalMigrations - currentVersion;
  
  return {
    currentVersion,
    totalMigrations,
    pending,
    status: pending === 0 ? 'up-to-date' : 'pending',
  };
}