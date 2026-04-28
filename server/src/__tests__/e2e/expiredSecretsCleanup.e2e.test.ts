import request from 'supertest';
import app from '../../app';
import {
  initTestDb,
  initTestRedis,
  cleanupTestDb,
  cleanupTestRedis,
  closeTestConnections,
  createTestUser,
  createTestSession,
  createTestOrganization,
  createTestProject,
  authHeaders,
  assertSuccess,
  assertUnauthorized,
  assertForbidden,
} from './setup';
import { query } from '../../db/db';
import { cleanupExpiredSecrets } from '../../jobs/cleanupExpiredSecrets';

describe('Expired Secrets Cleanup Tests', () => {
  let owner: any;
  let user: any;
  let orgId: string;
  let projectId: string;
  let ownerToken: string;
  let userToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    owner = await createTestUser({ name: 'Owner User' });
    user = await createTestUser({ name: 'Regular User' });

    const org = await createTestOrganization(owner.id, 'Cleanup Org');
    orgId = org.id;

    const project = await createTestProject(orgId, owner.id, 'Cleanup Project');
    projectId = project.id;

    ownerToken = await createTestSession(owner.id);
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('cleanupExpiredSecrets job', () => {
    it('should cleanup expired secrets', async () => {
      await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectId, 'EXPIRED_1', 'dev', new Date(Date.now() - 86400000), owner.id]
      );
      await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectId, 'EXPIRED_2', 'dev', new Date(Date.now() - 86400000), owner.id]
      );

      const result = await cleanupExpiredSecrets();
      expect(result.cleaned).toBe(2);
    });

    it('should handle no expired secrets', async () => {
      const result = await cleanupExpiredSecrets();
      expect(result.cleaned).toBe(0);
    });

    it('should not delete non-expired secrets', async () => {
      await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectId, 'NOT_EXPIRED', 'dev', new Date(Date.now() + 86400000), owner.id]
      );

      const result = await cleanupExpiredSecrets();
      expect(result.cleaned).toBe(0);
    });

    it('should handle secrets without expiration', async () => {
      await query(
        `INSERT INTO secrets (project_id, key, visibility, created_by)
         VALUES ($1, $2, $3, $4)`,
        [projectId, 'NO_EXPIRY', 'dev', owner.id]
      );

      const result = await cleanupExpiredSecrets();
      expect(result.cleaned).toBe(0);
    });

    it('should cleanup many expired secrets', async () => {
      const secretInserts = Array(100).fill(null).map((_, i) =>
        query(
          `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [projectId, `MANY_EXPIRED_${i}`, 'dev', new Date(Date.now() - 86400000), owner.id]
        )
      );
      await Promise.all(secretInserts);

      const result = await cleanupExpiredSecrets();
      expect(result.cleaned).toBe(100);
    });

    it('should cleanup secrets with different environments', async () => {
      await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectId, 'DEV_EXPIRED', 'dev', new Date(Date.now() - 86400000), owner.id]
      );
      await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectId, 'STAGING_EXPIRED', 'staging', new Date(Date.now() - 86400000), owner.id]
      );
      await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [projectId, 'PROD_EXPIRED', 'prod', new Date(Date.now() - 86400000), owner.id]
      );

      const result = await cleanupExpiredSecrets();
      expect(result.cleaned).toBe(3);
    });
  });

  describe('isSecretExpired function', () => {
    it('should return true for expired secret', async () => {
      const secret = await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [projectId, 'IS_EXPIRED', 'dev', new Date(Date.now() - 86400000), owner.id]
      );

      const { isSecretExpired } = await import('../../jobs/cleanupExpiredSecrets');
      const expired = await isSecretExpired(secret.rows[0].id);
      expect(expired).toBe(true);
    });

    it('should return false for non-expired secret', async () => {
      const secret = await query(
        `INSERT INTO secrets (project_id, key, visibility, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [projectId, 'NOT_EXPIRED', 'dev', new Date(Date.now() + 86400000), owner.id]
      );

      const { isSecretExpired } = await import('../../jobs/cleanupExpiredSecrets');
      const expired = await isSecretExpired(secret.rows[0].id);
      expect(expired).toBe(false);
    });

    it('should return false for secret without expiration', async () => {
      const secret = await query(
        `INSERT INTO secrets (project_id, key, visibility, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [projectId, 'NO_EXPIRY', 'dev', owner.id]
      );

      const { isSecretExpired } = await import('../../jobs/cleanupExpiredSecrets');
      const expired = await isSecretExpired(secret.rows[0].id);
      expect(expired).toBe(false);
    });
  });
});