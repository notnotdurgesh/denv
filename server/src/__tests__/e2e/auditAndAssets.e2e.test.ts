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
  assertUnauthorized,
  assertForbidden,
  assertSuccess,
  assertNotFound,
} from './setup';
import { query } from '../../db/db';

describe('Audit & Assets E2E Tests', () => {
  let admin: any;
  let orgOwner: any;
  let regularUser: any;
  let orgId: string;
  let projectId: string;
  let adminToken: string;
  let ownerToken: string;
  let userToken: string;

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

    const org = await createTestOrganization(orgOwner.id, 'Audit Test Org');
    orgId = org.id;

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, regularUser.id, 'member']
    );

    const project = await createTestProject(orgId, orgOwner.id, 'Audit Test Project');
    projectId = project.id;

    adminToken = await createTestSession(admin.id);
    ownerToken = await createTestSession(orgOwner.id);
    userToken = await createTestSession(regularUser.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // AUDIT LOGS
  // ============================================
  describe('Audit Logs', () => {
    beforeEach(async () => {
      // Create audit logs
      await query(
        `INSERT INTO audit_logs (org_id, project_id, user_id, action, resource_type, resource_id, ip_address, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [orgId, projectId, orgOwner.id, 'secret.create', 'secret', 'test-secret-1', '127.0.0.1', JSON.stringify({ key: 'TEST_KEY' })]
      );
      await query(
        `INSERT INTO audit_logs (org_id, project_id, user_id, action, resource_type, resource_id, ip_address, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [orgId, projectId, orgOwner.id, 'secret.update', 'secret', 'test-secret-2', '127.0.0.1', JSON.stringify({ key: 'TEST_KEY_2' })]
      );
      await query(
        `INSERT INTO audit_logs (org_id, project_id, user_id, action, resource_type, resource_id, ip_address, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [orgId, projectId, regularUser.id, 'secret.access', 'secret', 'test-secret-1', '127.0.0.1', JSON.stringify({ key: 'TEST_KEY' })]
      );
    });

    describe('GET /audit-logs', () => {
      it('should list audit logs', async () => {
        const response = await request(app)
          .get('/audit-logs')
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.logs.length).toBeGreaterThan(0);
      });

      it('should filter by action', async () => {
        const response = await request(app)
          .get('/audit-logs?action=secret.create')
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.logs.every((l: any) => l.action === 'secret.create')).toBe(true);
      });

      it('should filter by user', async () => {
        const response = await request(app)
          .get(`/audit-logs?userId=${orgOwner.id}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should filter by project', async () => {
        const response = await request(app)
          .get(`/audit-logs?projectId=${projectId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should filter by date range', async () => {
        const startDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const endDate = new Date().toISOString();

        const response = await request(app)
          .get(`/audit-logs?startDate=${startDate}&endDate=${endDate}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should support pagination', async () => {
        const response = await request(app)
          .get('/audit-logs?limit=10&offset=0')
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.logs.length).toBeLessThanOrEqual(10);
      });

      it('should reject unauthenticated', async () => {
        const response = await request(app).get('/audit-logs');
        assertUnauthorized(response);
      });
    });

    describe('GET /audit-logs/stats', () => {
      it('should get audit statistics', async () => {
        const response = await request(app)
          .get('/audit-logs/stats')
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body).toHaveProperty('total');
        expect(response.body).toHaveProperty('byAction');
      });
    });
  });

  // ============================================
  // PROJECT AUDIT LOG EXPORT
  // ============================================
  describe('Project Audit Log Export', () => {
    beforeEach(async () => {
      await query(
        `INSERT INTO audit_logs (org_id, project_id, user_id, action, resource_type, resource_id, ip_address)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [orgId, projectId, orgOwner.id, 'secret.create', 'secret', 'export-test', '127.0.0.1']
      );
    });

    describe('GET /projects/:projectId/audit-logs/export', () => {
      it('should export audit logs as JSON', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export?format=json`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body).toHaveProperty('logs');
      });

      it('should export audit logs as CSV', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export?format=csv`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.text).toContain('action');
      });

      it('should export audit logs as syslog', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export?format=syslog`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should export audit logs as CEF', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export?format=cef`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should filter export by date range', async () => {
        const startDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export?startDate=${startDate}&format=json`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should reject export for unauthorized project', async () => {
        const otherOrg = await createTestOrganization(admin.id, 'Other Audit Org');
        const otherProject = await createTestProject(otherOrg.id, admin.id, 'Other Audit Project');

        const response = await request(app)
          .get(`/projects/${otherProject.id}/audit-logs/export?format=json`)
          .set(authHeaders(ownerToken));

        assertForbidden(response);
      });
    });

    describe('GET /projects/:projectId/audit-logs/export/actions', () => {
      it('should get available actions', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export/actions`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.actions).toBeDefined();
        expect(Array.isArray(response.body.actions)).toBe(true);
      });
    });
  });

  // ============================================
  // USER ASSETS
  // ============================================
  describe('User Assets', () => {
    describe('GET /user-assets', () => {
      beforeEach(async () => {
        await query(
          `INSERT INTO user_assets (user_id, name, type, asset_data, status)
           VALUES ($1, $2, $3, $4, $5)`,
          [orgOwner.id, 'Test Key', 'ssh_key', 'ssh-rsa AAAAB...', 'active']
        );
      });

      it('should list own assets', async () => {
        const response = await request(app)
          .get('/user-assets')
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.assets.length).toBeGreaterThan(0);
      });

      it('should reject unauthenticated', async () => {
        const response = await request(app).get('/user-assets');
        assertUnauthorized(response);
      });
    });

    describe('GET /user-assets/user/:id', () => {
      beforeEach(async () => {
        await query(
          `INSERT INTO user_assets (user_id, name, type, asset_data, status)
           VALUES ($1, $2, $3, $4, $5)`,
          [regularUser.id, 'User Key', 'ssh_key', 'ssh-rsa AAAAB...', 'active']
        );
      });

      it('should list user assets as admin', async () => {
        const response = await request(app)
          .get(`/user-assets/user/${regularUser.id}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should reject as regular member', async () => {
        const response = await request(app)
          .get(`/user-assets/user/${orgOwner.id}`)
          .set(authHeaders(userToken));

        assertForbidden(response);
      });
    });

    describe('GET /user-assets/:id', () => {
      let assetId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO user_assets (user_id, name, type, asset_data, status)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [orgOwner.id, 'Detail Key', 'ssh_key', 'ssh-rsa AAAAB...', 'active']
        );
        assetId = result.rows[0].id;
      });

      it('should get asset details', async () => {
        const response = await request(app)
          .get(`/user-assets/${assetId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.asset.name).toBe('Detail Key');
      });

      it('should return 404 for non-existent asset', async () => {
        const response = await request(app)
          .get('/user-assets/00000000-0000-0000-0000-000000000000')
          .set(authHeaders(ownerToken));

        assertNotFound(response);
      });
    });

    describe('POST /user-assets', () => {
      it('should create user asset', async () => {
        const response = await request(app)
          .post('/user-assets')
          .set(authHeaders(ownerToken))
          .send({
            name: 'New SSH Key',
            type: 'ssh_key',
            assetData: 'ssh-rsa NEWKEY...',
          });

        assertSuccess(response, 201);
        expect(response.body.asset.name).toBe('New SSH Key');
      });

      it('should create PEM asset', async () => {
        const response = await request(app)
          .post('/user-assets')
          .set(authHeaders(ownerToken))
          .send({
            name: 'New PEM',
            type: 'pem',
            assetData: '-----BEGIN RSA PRIVATE KEY-----...',
          });

        assertSuccess(response, 201);
      });

      it('should reject asset without name', async () => {
        const response = await request(app)
          .post('/user-assets')
          .set(authHeaders(ownerToken))
          .send({
            type: 'ssh_key',
            assetData: 'ssh-rsa AAAAB...',
          });

        expect(response.status).toBe(400);
      });

      it('should reject asset without type', async () => {
        const response = await request(app)
          .post('/user-assets')
          .set(authHeaders(ownerToken))
          .send({
            name: 'Test Key',
            assetData: 'data',
          });

        expect(response.status).toBe(400);
      });

      it('should reject invalid asset type', async () => {
        const response = await request(app)
          .post('/user-assets')
          .set(authHeaders(ownerToken))
          .send({
            name: 'Invalid Key',
            type: 'invalid_type',
            assetData: 'data',
          });

        expect(response.status).toBe(400);
      });
    });

    describe('DELETE /user-assets/:id', () => {
      let assetId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO user_assets (user_id, name, type, asset_data, status)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [orgOwner.id, 'Revoke Key', 'ssh_key', 'ssh-rsa AAAAB...', 'active']
        );
        assetId = result.rows[0].id;
      });

      it('should revoke own asset', async () => {
        const response = await request(app)
          .delete(`/user-assets/${assetId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);

        // Verify revoked
        const verify = await query('SELECT status FROM user_assets WHERE id = $1', [assetId]);
        expect(verify.rows[0].status).toBe('revoked');
      });

      it('should reject revoke for non-existent asset', async () => {
        const response = await request(app)
          .delete('/user-assets/00000000-0000-0000-0000-000000000000')
          .set(authHeaders(ownerToken));

        assertNotFound(response);
      });
    });
  });

  // ============================================
  // SECURITY TESTS
  // ============================================
  describe('Security Tests', () => {
    it('should not expose sensitive audit log data', async () => {
      const response = await request(app)
        .get('/audit-logs')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      response.body.logs.forEach((log: any) => {
        expect(log).not.toHaveProperty('metadata');
      });
    });

    it('should not expose asset data in list', async () => {
      await query(
        `INSERT INTO user_assets (user_id, name, type, asset_data, status)
         VALUES ($1, $2, $3, $4, $5)`,
        [orgOwner.id, 'Sensitive Key', 'ssh_key', 'secret-data', 'active']
      );

      const response = await request(app)
        .get('/user-assets')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      response.body.assets.forEach((asset: any) => {
        expect(asset).not.toHaveProperty('asset_data');
      });
    });
  });
});