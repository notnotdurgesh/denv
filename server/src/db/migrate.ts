import fs from 'fs';
import path from 'path';
import { query } from './db';
import { initMigrations, runPendingMigrations, getMigrationStatus } from './migration';
import { runSqlMigrations, getSqlMigrationStatus } from './sqlMigrations';
import logger from '../utils/logger';

async function waitForDatabase(retries = 10, delayMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await query('SELECT 1');
      return;
    } catch (err: any) {
      logger.warn({ attempt, retries, error: err?.message || err }, 'Database not ready yet');
      if (attempt === retries) {
        throw new Error('Unable to connect to the database after multiple attempts');
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * Run all database migrations:
 * 1. Apply base schema.sql
 * 2. Apply incremental column fixes
 * 3. Run versioned migrations
 */
export async function runMigrations() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');

  await waitForDatabase();

  try {
    logger.info('Running migrations...');

    // Step 1: Apply base schema
    logger.info('Applying base schema...');
    await query(schema);

    // Step 2: Incremental fixes for existing tables (backward compatibility)
    logger.info('Applying incremental fixes...');
    await query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='public_key') THEN
          ALTER TABLE users ADD COLUMN public_key TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='encrypted_private_key') THEN
          ALTER TABLE users ADD COLUMN encrypted_private_key TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='project_members' AND column_name='encrypted_project_key') THEN
          ALTER TABLE project_members ADD COLUMN encrypted_project_key TEXT;
        END IF;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='projects' AND column_name='master_key') THEN
          ALTER TABLE projects ALTER COLUMN master_key SET DEFAULT encode(gen_random_bytes(32), 'hex');
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='projects' AND column_name='org_id') THEN
          ALTER TABLE projects ADD COLUMN org_id UUID REFERENCES organizations(id) ON DELETE CASCADE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='projects' AND column_name='offline_enabled') THEN
          ALTER TABLE projects ADD COLUMN offline_enabled BOOLEAN NOT NULL DEFAULT FALSE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='totp_secret') THEN
          ALTER TABLE users ADD COLUMN totp_secret TEXT;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='mfa_enabled') THEN
          ALTER TABLE users ADD COLUMN mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='is_new_user') THEN
          ALTER TABLE users ADD COLUMN is_new_user BOOLEAN NOT NULL DEFAULT TRUE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='projects' AND column_name='key_rotation_required') THEN
          ALTER TABLE projects ADD COLUMN key_rotation_required BOOLEAN NOT NULL DEFAULT FALSE;
        END IF;
      END $$;
    `);

    // Step 3: Initialize and run versioned TypeScript migrations
    logger.info('Initializing TypeScript migration tracking...');
    await initMigrations();

    const pendingCount = await runPendingMigrations();

    // Log TypeScript migration status
    const status = await getMigrationStatus();
    logger.info({
      currentVersion: status.currentVersion,
      totalMigrations: status.totalMigrations,
      pending: status.pending,
      appliedNow: pendingCount,
    }, 'TypeScript migrations completed');

    // Step 4: Run SQL file migrations from migrations folder
    logger.info('Running SQL file migrations...');
    const migrationsDir = path.join(__dirname, 'migrations');
    const sqlPendingCount = await runSqlMigrations(migrationsDir);
    
    const sqlStatus = await getSqlMigrationStatus(migrationsDir);
    logger.info({
      sqlApplied: sqlStatus.appliedCount,
      sqlAvailable: sqlStatus.availableCount,
      sqlPending: sqlStatus.pendingCount,
      sqlAppliedNow: sqlPendingCount,
    }, 'SQL migrations completed');

  } catch (err: any) {
    logger.error({ err: err.message }, 'Migration failed');
    throw err;
  }
}