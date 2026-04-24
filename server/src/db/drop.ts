import pool from './db';

const drop = async () => {
  await pool.query(`
    DROP TABLE IF EXISTS 
      audit_logs, secrets, secret_grants, webhooks,
      project_members, projects, access_presets, user_assets,
      user_sessions, users,
      organization_members, organizations
    CASCADE;
  `);
  console.log(' All tables dropped successfully');
  await pool.end();
};

drop().catch(e => { console.error(e); process.exit(1); });
