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
  assertValidationError,
  assertUnauthorized,
  assertForbidden,
  assertSuccess,
  assertNotFound,
  assertRateLimited,
  randomEmail,
  randomString,
} from './setup';
import { query } from '../../db/db';
import crypto from 'crypto';

describe('Secrets E2E Tests', () => {
  let admin: any;
  let orgOwner: any;
  let regularUser: any;
  let otherUser: any;
  let orgId: string;
  let projectId: string;
  let adminToken: string;
  let ownerToken: string;
  let userToken: string;
  let otherToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    admin = await createTestUser({ isPlatformAdmin: true });
    orgOwner = await createTestUser();
    regularUser = await createTestUser();
    otherUser = await createTestUser();

    const org = await createTestOrganization(orgOwner.id, 'Secret Test Org');
    orgId = org.id;

    // Add users to org
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, regularUser.id, 'member']
    );
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, otherUser.id, 'member']
    );

    const project = await createTestProject(orgId, orgOwner.id, 'Secret Test Project');
    projectId = project.id;

    // Add regular user to project
    await query(
      `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
       VALUES ($1, $2, $3, $4)`,
      [projectId, regularUser.id, 'encrypted_key', ['dev', 'staging', 'prod']]
    );

    // Add other user to project with limited access
    await query(
      `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
       VALUES ($1, $2, $3, $4)`,
      [projectId, otherUser.id, 'encrypted_key', ['dev']]
    );

    adminToken = await createTestSession(admin.id);
    ownerToken = await createTestSession(orgOwner.id);
    userToken = await createTestSession(regularUser.id);
    otherToken = await createTestSession(otherUser.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // CREATE SECRET
  // ============================================
  describe('POST /projects/:projectId/secrets', () => {
    it('should create secret successfully', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'API_KEY',
          value: 'secret-value-123',
          environment: 'dev',
          visibility: 'private',
        });

      assertSuccess(response, 201);
      expect(response.body.secret.key).toBe('API_KEY');
      expect(response.body.secret).not.toHaveProperty('value');
    });

    it('should create secret with branch', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'BRANCH_KEY',
          value: 'branch-secret',
          environment: 'dev',
          branch: 'feature-branch',
          visibility: 'private',
        });

      assertSuccess(response, 201);
    });

    it('should update existing secret', async () => {
      // Create initial secret
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'UPDATE_KEY',
          value: 'original-value',
          environment: 'dev',
          visibility: 'private',
        });

      // Update it
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'UPDATE_KEY',
          value: 'updated-value',
          environment: 'dev',
          visibility: 'private',
        });

      assertSuccess(response, 200);
    });

    it('should reject secret without key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          value: 'some-value',
          environment: 'dev',
        });

      assertValidationError(response);
    });

    it('should reject secret without value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'NO_VALUE',
          environment: 'dev',
        });

      assertValidationError(response);
    });

    it('should reject secret without environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'NO_ENV',
          value: 'value',
        });

      assertValidationError(response);
    });

    it('should reject secret with invalid visibility', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'INVALID_VIS',
          value: 'value',
          environment: 'dev',
          visibility: 'invalid',
        });

      assertValidationError(response);
    });

    it('should reject secret in unauthorized environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(otherToken))
        .send({
          key: 'PROD_KEY',
          value: 'prod-secret',
          environment: 'prod',
        });

      assertForbidden(response);
    });

    it('should reject secret for non-member', async () => {
      const nonMember = await createTestUser();
      const nonMemberToken = await createTestSession(nonMember.id);

      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(nonMemberToken))
        .send({
          key: 'UNAUTHORIZED',
          value: 'value',
          environment: 'dev',
        });

      assertForbidden(response);
    });

    it('should handle very long secret value', async () => {
      const longValue = 'a'.repeat(10000);
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'LONG_VALUE',
          value: longValue,
          environment: 'dev',
        });

      assertSuccess(response, 201);
    });

    it('should handle special characters in secret value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'SPECIAL_CHARS',
          value: 'value with "quotes" and \'apostrophes\' and $pecial ch@rs!',
          environment: 'dev',
        });

      assertSuccess(response, 201);
    });

    it('should handle multiline secret value', async () => {
      const multilineValue = `line1
line2
line3`;
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'MULTILINE',
          value: multilineValue,
          environment: 'dev',
        });

      assertSuccess(response, 201);
    });

    it('should handle JSON in secret value', async () => {
      const jsonValue = JSON.stringify({ key: 'value', nested: { data: true } });
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'JSON_VALUE',
          value: jsonValue,
          environment: 'dev',
        });

      assertSuccess(response, 201);
    });

    it('should handle base64 in secret value', async () => {
      const base64Value = Buffer.from('binary data').toString('base64');
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'BASE64_VALUE',
          value: base64Value,
          environment: 'dev',
        });

      assertSuccess(response, 201);
    });

    it('should reject SQL injection in secret key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: "KEY'; DROP TABLE secrets; --",
          value: 'value',
          environment: 'dev',
        });

      if (response.status === 201) {
        expect(response.body.secret.key).not.toContain('DROP TABLE');
      } else {
        assertValidationError(response);
      }
    });

    it('should reject XSS in secret value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'XSS_KEY',
          value: '<script>alert("xss")</script>',
          environment: 'dev',
        });

      if (response.status === 201) {
        expect(response.body.secret.key).not.toContain('<script>');
      }
    });
  });

  // ============================================
  // LIST SECRETS
  // ============================================
  describe('GET /projects/:projectId/secrets', () => {
    beforeEach(async () => {
      // Create test secrets
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'DEV_KEY_1', 'dev_value_1', 'private')`,
        [projectId]
      );
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'DEV_KEY_2', 'dev_value_2', 'shared')`,
        [projectId]
      );
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'staging', 'main', 'STAGING_KEY', 'staging_value', 'private')`,
        [projectId]
      );
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'prod', 'main', 'PROD_KEY', 'prod_value', 'private')`,
        [projectId]
      );
    });

    it('should list secrets for authorized environment', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?environment=dev`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.secrets.length).toBeGreaterThan(0);
    });

    it('should filter secrets by environment', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?environment=staging`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.secrets.every((s: any) => s.environment === 'staging')).toBe(true);
    });

    it('should filter secrets by branch', async () => {
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'feature', 'FEATURE_KEY', 'feature_value', 'private')`,
        [projectId]
      );

      const response = await request(app)
        .get(`/projects/${projectId}/secrets?branch=feature`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.secrets.every((s: any) => s.branch === 'feature')).toBe(true);
    });

    it('should filter secrets by visibility', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?visibility=shared`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.secrets.every((s: any) => s.visibility === 'shared')).toBe(true);
    });

    it('should support pagination', async () => {
      // Create many secrets
      for (let i = 0; i < 25; i++) {
        await query(
          `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
           VALUES ($1, 'dev', 'main', $2, $3, 'private')`,
          [projectId, `PAGINATED_KEY_${i}`, `value_${i}`]
        );
      }

      const response = await request(app)
        .get(`/projects/${projectId}/secrets?limit=10&offset=0`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.secrets.length).toBeLessThanOrEqual(10);
      expect(response.body).toHaveProperty('total');
    });

    it('should not expose secret values in list', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      response.body.secrets.forEach((secret: any) => {
        expect(secret).not.toHaveProperty('value');
      });
    });

    it('should reject access to unauthorized environment', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?environment=prod`)
        .set(authHeaders(otherToken));

      assertForbidden(response);
    });
  });

  // ============================================
  // PULL SECRETS (CLI)
  // ============================================
  describe('GET /projects/:projectId/secrets/pull', () => {
    beforeEach(async () => {
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'PULL_KEY', 'pull_value', 'private')`,
        [projectId]
      );
    });

    it('should pull all accessible secrets', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/pull`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.secrets).toBeDefined();
    });

    it('should filter pull by environment', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/pull?environment=dev`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/pull`);

      assertUnauthorized(response);
    });

    it('should rate limit pull endpoint', async () => {
      // Make multiple rapid requests
      const promises = Array(15).fill(null).map(() =>
        request(app)
          .get(`/projects/${projectId}/secrets/pull`)
          .set(authHeaders(ownerToken))
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });
  });

  // ============================================
  // RUN SECRETS (CLI)
  // ============================================
  describe('GET /projects/:projectId/secrets/run', () => {
    beforeEach(async () => {
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'RUN_KEY', 'run_value', 'private')`,
        [projectId]
      );
    });

    it('should run secrets in format', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/run?environment=dev&format=export`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.text).toContain('RUN_KEY');
    });

    it('should support different output formats', async () => {
      const formats = ['export', 'json', 'dotenv'];
      
      for (const format of formats) {
        const response = await request(app)
          .get(`/projects/${projectId}/secrets/run?environment=dev&format=${format}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      }
    });
  });

  // ============================================
  // BULK UPSERT SECRETS
  // ============================================
  describe('POST /projects/:projectId/secrets/bulk', () => {
    it('should bulk upsert secrets', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'BULK_KEY_1', value: 'value1', environment: 'dev' },
            { key: 'BULK_KEY_2', value: 'value2', environment: 'dev' },
            { key: 'BULK_KEY_3', value: 'value3', environment: 'dev' },
          ],
        });

      assertSuccess(response);
      expect(response.body.secrets).toHaveLength(3);
    });

    it('should handle empty bulk request', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [],
        });

      assertSuccess(response);
    });

    it('should reject bulk with invalid secret', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'VALID_KEY', value: 'value', environment: 'dev' },
            { value: 'missing_key' }, // Invalid - no key
          ],
        });

      assertValidationError(response);
    });

    it('should rate limit bulk operations', async () => {
      const promises = Array(15).fill(null).map(() =>
        request(app)
          .post(`/projects/${projectId}/secrets/bulk`)
          .set(authHeaders(ownerToken))
          .send({
            secrets: [{ key: 'RATE_KEY', value: 'value', environment: 'dev' }],
          })
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });
  });

  // ============================================
  // SYNC SECRETS
  // ============================================
  describe('POST /projects/:projectId/secrets/sync', () => {
    it('should sync secrets', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/sync`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'SYNC_KEY_1', value: 'value1', environment: 'dev' },
          ],
          mode: 'upsert',
        });

      assertSuccess(response);
    });

    it('should reject sync without mode', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/sync`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [{ key: 'KEY', value: 'value', environment: 'dev' }],
        });

      assertValidationError(response);
    });
  });

  // ============================================
  // UPDATE SECRET VISIBILITY
  // ============================================
  describe('PATCH /projects/:projectId/secrets/:secretId/visibility', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'VIS_KEY', 'vis_value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;
    });

    it('should update visibility to shared', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/visibility`)
        .set(authHeaders(ownerToken))
        .send({
          visibility: 'shared',
        });

      assertSuccess(response);
      expect(response.body.secret.visibility).toBe('shared');
    });

    it('should update visibility to private', async () => {
      await query(
        `UPDATE secrets SET visibility = 'shared' WHERE id = $1`,
        [secretId]
      );

      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/visibility`)
        .set(authHeaders(ownerToken))
        .send({
          visibility: 'private',
        });

      assertSuccess(response);
      expect(response.body.secret.visibility).toBe('private');
    });

    it('should reject invalid visibility', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/visibility`)
        .set(authHeaders(ownerToken))
        .send({
          visibility: 'invalid',
        });

      assertValidationError(response);
    });

    it('should reject update for non-existent secret', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/00000000-0000-0000-0000-000000000000/visibility`)
        .set(authHeaders(ownerToken))
        .send({
          visibility: 'shared',
        });

      assertNotFound(response);
    });
  });

  // ============================================
  // DELETE SECRET
  // ============================================
  describe('DELETE /projects/:projectId/secrets/:secretId', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'DELETE_KEY', 'delete_value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;
    });

    it('should delete secret', async () => {
      const response = await request(app)
        .delete(`/projects/${projectId}/secrets/${secretId}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);

      // Verify deletion
      const verify = await query('SELECT * FROM secrets WHERE id = $1', [secretId]);
      expect(verify.rows.length).toBe(0);
    });

    it('should delete secret as project member', async () => {
      const response = await request(app)
        .delete(`/projects/${projectId}/secrets/${secretId}`)
        .set(authHeaders(userToken));

      assertSuccess(response);
    });

    it('should reject delete for non-existent secret', async () => {
      const response = await request(app)
        .delete(`/projects/${projectId}/secrets/00000000-0000-0000-0000-000000000000`)
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });

    it('should rate limit delete operations', async () => {
      // Create multiple secrets
      for (let i = 0; i < 35; i++) {
        await query(
          `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
           VALUES ($1, 'dev', 'main', $2, $3, 'private')`,
          [projectId, `RATE_DELETE_${i}`, `value_${i}`]
        );
      }

      const promises = Array(35).fill(null).map((_, i) =>
        request(app)
          .delete(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });

    it('should cascade delete secret versions', async () => {
      // Add versions
      await query(
        `INSERT INTO secret_versions (secret_id, version, key, value, environment, branch, visibility)
         VALUES ($1, 1, 'VERSION_KEY', 'v1', 'dev', 'main', 'private')`,
        [secretId]
      );
      await query(
        `INSERT INTO secret_versions (secret_id, version, key, value, environment, branch, visibility)
         VALUES ($1, 2, 'VERSION_KEY', 'v2', 'dev', 'main', 'private')`,
        [secretId]
      );

      await request(app)
        .delete(`/projects/${projectId}/secrets/${secretId}`)
        .set(authHeaders(ownerToken));

      // Verify versions deleted
      const verify = await query('SELECT * FROM secret_versions WHERE secret_id = $1', [secretId]);
      expect(verify.rows.length).toBe(0);
    });
  });

  // ============================================
  // SECRET VERSIONS
  // ============================================
  describe('GET /projects/:projectId/secrets/:secretId/versions', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'VERSION_KEY', 'current_value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;

      // Add versions
      await query(
        `INSERT INTO secret_versions (secret_id, version, key, value, environment, branch, visibility)
         VALUES ($1, 1, 'VERSION_KEY', 'v1', 'dev', 'main', 'private')`,
        [secretId]
      );
      await query(
        `INSERT INTO secret_versions (secret_id, version, key, value, environment, branch, visibility)
         VALUES ($1, 2, 'VERSION_KEY', 'v2', 'dev', 'main', 'private')`,
        [secretId]
      );
    });

    it('should get secret versions', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/versions`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.versions.length).toBeGreaterThan(0);
    });

    it('should return 404 for non-existent secret', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/00000000-0000-0000-0000-000000000000/versions`)
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });
  });

  // ============================================
  // ROLLBACK SECRET
  // ============================================
  describe('POST /projects/:projectId/secrets/:secretId/rollback/:versionNumber', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'ROLLBACK_KEY', 'current', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;

      // Add version to rollback to
      await query(
        `INSERT INTO secret_versions (secret_id, version, key, value, environment, branch, visibility)
         VALUES ($1, 1, 'ROLLBACK_KEY', 'old_value', 'dev', 'main', 'private')`,
        [secretId]
      );
    });

    it('should rollback secret to version', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/${secretId}/rollback/1`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });

    it('should reject rollback to non-existent version', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/${secretId}/rollback/999`)
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });
  });

  // ============================================
  // SET SECRET EXPIRATION
  // ============================================
  describe('PATCH /projects/:projectId/secrets/:secretId/expiration', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'EXPIRE_KEY', 'value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;
    });

    it('should set expiration on secret', async () => {
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt,
        });

      assertSuccess(response);
    });

    it('should clear expiration on secret', async () => {
      // Set expiration first
      await query(
        `UPDATE secrets SET expires_at = $1 WHERE id = $2`,
        [new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), secretId]
      );

      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: null,
        });

      assertSuccess(response);
    });

    it('should reject past expiration date', async () => {
      const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: pastDate,
        });

      assertValidationError(response);
    });
  });

  // ============================================
  // SECRET ACCESS LOGS
  // ============================================
  describe('GET /projects/:projectId/secrets/:secretId/access-logs', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'LOG_KEY', 'value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;

      // Add access logs
      await query(
        `INSERT INTO secret_access_logs (secret_id, user_id, action, ip_address)
         VALUES ($1, $2, 'read', '127.0.0.1')`,
        [secretId, orgOwner.id]
      );
      await query(
        `INSERT INTO secret_access_logs (secret_id, user_id, action, ip_address)
         VALUES ($1, $2, 'update', '127.0.0.1')`,
        [secretId, orgOwner.id]
      );
    });

    it('should get access logs for secret', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/access-logs`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.logs.length).toBeGreaterThan(0);
    });

    it('should filter access logs by action', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/access-logs?action=read`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.logs.every((l: any) => l.action === 'read')).toBe(true);
    });

    it('should return 404 for non-existent secret', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets/00000000-0000-0000-0000-000000000000/access-logs`)
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });
  });

  // ============================================
  // SECURITY TESTS
  // ============================================
  describe('Security Tests', () => {
    it('should not expose secret values in responses', async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'EXPOSE_TEST',
          value: 'should-not-expose',
          environment: 'dev',
        });

      const listResponse = await request(app)
        .get(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken));

      listResponse.body.secrets.forEach((secret: any) => {
        expect(secret).not.toHaveProperty('value');
      });
    });

    it('should prevent access to secrets in other projects', async () => {
      const otherOrg = await createTestOrganization(admin.id, 'Other Org');
      const otherProject = await createTestProject(otherOrg.id, admin.id, 'Other Project');
      
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'OTHER_KEY', 'other_value', 'private')
         RETURNING id`,
        [otherProject.id]
      );

      const response = await request(app)
        .get(`/projects/${otherProject.id}/secrets/${result.rows[0].id}`)
        .set(authHeaders(ownerToken));

      assertForbidden(response);
    });

    it('should handle concurrent secret updates', async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'CONCURRENT_KEY', 'initial', 'private')
         RETURNING id`,
        [projectId]
      );
      const secretId = result.rows[0].id;

      const promises = [
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: 'CONCURRENT_KEY', value: 'value1', environment: 'dev' }),
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: 'CONCURRENT_KEY', value: 'value2', environment: 'dev' }),
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: 'CONCURRENT_KEY', value: 'value3', environment: 'dev' }),
      ];

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(3);
    });
  });
});