import fs from 'fs';
import path from 'path';
import pool from './db';

async function waitForDatabase(retries = 10, delayMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err: any) {
      console.warn(`Database not ready yet (attempt ${attempt}/${retries}): ${err?.message || err}`);
      if (attempt === retries) {
        throw new Error('Unable to connect to the database after multiple attempts');
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function runMigrations() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');

  await waitForDatabase();

  try {
    console.log('Running migrations...');
    await pool.query(schema);

    // Incremental fixes for existing tables
    await pool.query(`
      DO $$ 
      BEGIN 
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='projects' AND column_name='org_id') THEN
          ALTER TABLE projects ADD COLUMN org_id UUID REFERENCES organizations(id) ON DELETE CASCADE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='projects' AND column_name='offline_enabled') THEN
          ALTER TABLE projects ADD COLUMN offline_enabled BOOLEAN NOT NULL DEFAULT FALSE;
        END IF;
      END $$;
    `);

    console.log(' Migrations completed successfully');
  } catch (err: any) {
    console.error(' Migration failed:', err);
    throw err;
  }
}
