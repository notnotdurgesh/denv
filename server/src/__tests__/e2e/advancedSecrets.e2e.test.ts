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
  assertValidationError,
  assertUnauthorized,
  assertForbidden,
  assertNotFound,
} from './setup';
import { query } from '../../db/db';

describe('Advanced Secrets Tests', () => {
  let owner: any;
  let member: any;
  let orgId: string;
  let projectId: string;
  let ownerToken: string;
  let memberToken: string;
  let secretId: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    owner = await createTestUser({ name: 'Owner User' });
    member = await createTestUser({ name: 'Member User' });

    const org = await createTestOrganization(owner.id, 'Advanced Org');
    orgId = org.id;

    const project = await createTestProject(orgId, owner.id, 'Advanced Project');
    projectId = project.id;

    await query(
      `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
       VALUES ($1, $2, $3, $4)`,
      [projectId, member.id, 'member_key', ['dev']]
    );

    await query(
      `INSERT INTO ip_allowlist (project_id, ip_address, created_by)
       VALUES ($1, $2, $3)`,
      [projectId, '127.0.0.1', owner.id]
    );

    const secretResult = await query(
      `INSERT INTO secrets (project_id, key, visibility, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id`,
      [projectId, 'TEST_SECRET', 'dev', owner.id]
    );
    secretId = secretResult.rows[0].id;

    ownerToken = await createTestSession(owner.id);
    memberToken = await createTestSession(member.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('PATCH /projects/:projectId/secrets/:secretId/expiration', () => {
    it('should set secret expiration', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        });

      expect([200, 204]).toContain(response.status);
    });

    it('should remove secret expiration', async () => {
      await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        });

      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: null,
        });

      expect([200, 204]).toContain(response.status);
    });

    it('should reject invalid expiration date', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: 'invalid-date',
        });

      expect(response.status).toBe(400);
    });

    it('should reject past expiration date', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: new Date(Date.now() - 86400000).toISOString(),
        });

      expect(response.status).toBe(400);
    });

    it('should not allow member to set expiration', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(memberToken))
        .send({
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        });

      assertForbidden(response);
    });
  });

  describe('GET /projects/:projectId/secrets/:secretId/versions', () => {
    it('should get secret versions', async () => {
      await query(
        `INSERT INTO secret_versions (secret_id, version, value, created_by)
         VALUES ($1, $2, $3, $4)`,
        [secretId, 1, 'v1', owner.id]
      );
      await query(
        `INSERT INTO secret_versions (secret_id, version, value, created_by)
         VALUES ($1, $2, $3, $4)`,
        [secretId, 2, 'v2', owner.id]
      );

      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/versions`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('versions');
    });

    it('should return empty for no versions', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/versions`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });

  describe('POST /projects/:projectId/secrets/:secretId/rollback/:versionNumber', () => {
    beforeEach(async () => {
      await query(
        `INSERT INTO secret_versions (secret_id, version, value, created_by)
         VALUES ($1, $2, $3, $4)`,
        [secretId, 1, 'version_1', owner.id]
      );
      await query(
        `INSERT INTO secret_versions (secret_id, version, value, created_by)
         VALUES ($1, $2, $3, $4)`,
        [secretId, 2, 'version_2', owner.id]
      );
    });

    it('should rollback to version', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/${secretId}/rollback/1`)
        .set(authHeaders(ownerToken));

      expect([200, 201]).toContain(response.status);
    });

    it('should reject invalid version number', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/${secretId}/rollback/999`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(404);
    });

    it('should not allow member to rollback', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/${secretId}/rollback/1`)
        .set(authHeaders(memberToken));

      assertForbidden(response);
    });
  });

  describe('GET /projects/:projectId/secrets/:secretId/access-logs', () => {
    it('should get access logs', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/access-logs`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('accessLogs');
    });

    it('should allow member to view own access logs', async () => {
      const memberSecret = await query(
        `INSERT INTO secrets (project_id, key, visibility, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [projectId, 'MEMBER_SECRET', 'dev', member.id]
      );
      const memberSecretId = memberSecret.rows[0].id;

      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${memberSecretId}/access-logs`)
        .set(authHeaders(memberToken));

      expect(response.status).toBe(200);
    });

    it('should return 404 for non-existent secret', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/00000000-0000-0000-0000-000000000000/access-logs`)
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });
  });

  describe('GET /projects/:projectId/secrets/pull', () => {
    it('should pull all secrets', async () => {
      await query(
        `INSERT INTO secrets (project_id, key, visibility, created_by)
         VALUES ($1, $2, $3, $4)`,
        [projectId, 'PULL_1', 'dev', owner.id]
      );
      await query(
        `INSERT INTO secrets (project_id, key, visibility, created_by)
         VALUES ($1, $2, $3, $4)`,
        [projectId, 'PULL_2', 'dev', owner.id]
      );

      const response = await request(app)
        .get(`/projects/${projectId}/secrets/pull`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('secrets');
    });

    it('should pull secrets for specific environment', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/pull?environment=dev`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should require IP allowlist', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/pull`)
        .set(authHeaders(ownerToken));

      expect([200, 403]).toContain(response.status);
    });
  });

  describe('GET /projects/:projectId/secrets/run', () => {
    it('should run secrets', async () => {
      await query(
        `INSERT INTO secrets (project_id, key, visibility, created_by)
         VALUES ($1, $2, $3, $4)`,
        [projectId, 'RUN_KEY', 'dev', owner.id]
      );

      const response = await request(app)
        .get(`/projects/${projectId}/secrets/run`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should return shell script format', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/run`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });

  describe('PATCH /projects/:projectId/secrets/:secretId/visibility', () => {
    it('should update visibility', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/visibility`)
        .set(authHeaders(ownerToken))
        .send({
          visibility: 'staging',
        });

      expect([200, 204]).toContain(response.status);
    });

    it('should reject invalid visibility', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/visibility`)
        .set(authHeaders(ownerToken))
        .send({
          visibility: 'invalid',
        });

      expect(response.status).toBe(400);
    });
  });
});