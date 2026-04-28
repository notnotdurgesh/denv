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
} from './setup';
import { query } from '../../db/db';

describe('Secret Bulk Operations Tests', () => {
  let owner: any;
  let member: any;
  let orgId: string;
  let projectId: string;
  let ownerToken: string;
  let memberToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    owner = await createTestUser({ name: 'Owner User' });
    member = await createTestUser({ name: 'Member User' });

    const org = await createTestOrganization(owner.id, 'Bulk Org');
    orgId = org.id;

    const project = await createTestProject(orgId, owner.id, 'Bulk Project');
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

    ownerToken = await createTestSession(owner.id);
    memberToken = await createTestSession(member.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('POST /projects/:projectId/secrets/bulk - Create', () => {
    it('should bulk create secrets', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'KEY_1', value: 'value1', environment: 'dev' },
            { key: 'KEY_2', value: 'value2', environment: 'dev' },
            { key: 'KEY_3', value: 'value3', environment: 'dev' },
          ],
        });

      assertSuccess(response, 201);
      expect(response.body).toHaveProperty('secrets');
    });

    it('should bulk create 100 secrets', async () => {
      const secrets = Array(100).fill(null).map((_, i) => ({
        key: `BULK_KEY_${i}`,
        value: `value_${i}`,
        environment: 'dev',
      }));

      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({ secrets });

      expect(response.status).toBe(201);
    });

    it('should bulk create with different environments', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'DEV_KEY', value: 'dev_value', environment: 'dev' },
            { key: 'STAGING_KEY', value: 'staging_value', environment: 'staging' },
            { key: 'PROD_KEY', value: 'prod_value', environment: 'prod' },
          ],
        });

      assertSuccess(response, 201);
    });

    it('should reject bulk without secrets array', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({});

      assertValidationError(response, 'secrets');
    });

    it('should reject bulk with non-array secrets', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: 'not-an-array',
        });

      expect(response.status).toBe(400);
    });

    it('should reject bulk with empty array', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [],
        });

      expect(response.status).toBe(400);
    });

    it('should reject bulk without auth', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .send({
          secrets: [{ key: 'KEY', value: 'value', environment: 'dev' }],
        });

      assertUnauthorized(response);
    });

    it('should handle bulk with duplicate keys (upsert)', async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({ key: 'DUPE_KEY', value: 'old', environment: 'dev' });

      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'DUPE_KEY', value: 'new', environment: 'dev' },
          ],
        });

      expect(response.status).toBe(201);
    });
  });

  describe('POST /projects/:projectId/secrets/bulk - Update', () => {
    beforeEach(async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({ key: 'UPDATE_KEY', value: 'initial', environment: 'dev' });
    });

    it('should bulk update secrets', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'UPDATE_KEY', value: 'updated', environment: 'dev' },
          ],
        });

      expect(response.status).toBe(201);
    });

    it('should handle bulk mixed create/update', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'UPDATE_KEY', value: 'updated', environment: 'dev' },
            { key: 'NEW_KEY', value: 'new', environment: 'dev' },
          ],
        });

      expect(response.status).toBe(201);
    });
  });

  describe('POST /projects/:projectId/secrets/bulk - Large Payload', () => {
    it('should handle 500 secrets', async () => {
      const secrets = Array(500).fill(null).map((_, i) => ({
        key: `LARGE_${i}`,
        value: `value_${i}`,
        environment: 'dev',
      }));

      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({ secrets });

      expect(response.status).toBe(201);
    });

    it('should reject oversized payload', async () => {
      const secrets = Array(10000).fill(null).map((_, i) => ({
        key: `OVER_${i}`,
        value: `value_${i}`,
        environment: 'dev',
      }));

      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({ secrets });

      expect(response.status).toBe(413);
    });
  });

  describe('POST /projects/:projectId/secrets/sync', () => {
    it('should sync secrets', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/sync`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'SYNC_1', value: 'val1' },
            { key: 'SYNC_2', value: 'val2' },
          ],
        });

      expect([200, 201]).toContain(response.status);
    });

    it('should handle empty sync', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/sync`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [],
        });

      expect([200, 201]).toContain(response.status);
    });
  });
});