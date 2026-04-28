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
} from './setup';
import { query } from '../../db/db';
import crypto from 'crypto';

describe('RBAC Comprehensive Tests', () => {
  let platformAdmin: any;
  let orgOwner: any;
  let orgAdmin: any;
  let orgMember: any;
  let projectMember: any;
  let outsider: any;
  let orgId: string;
  let projectId: string;
  let adminToken: string;
  let ownerToken: string;
  let orgAdminToken: string;
  let memberToken: string;
  let projectMemberToken: string;
  let outsiderToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    // Create all role types
    platformAdmin = await createTestUser({ isPlatformAdmin: true });
    orgOwner = await createTestUser();
    orgAdmin = await createTestUser();
    orgMember = await createTestUser();
    projectMember = await createTestUser();
    outsider = await createTestUser();

    const org = await createTestOrganization(orgOwner.id, 'RBAC Test Org');
    orgId = org.id;

    // Add org members
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, orgAdmin.id, 'admin']
    );
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, orgMember.id, 'member']
    );
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, projectMember.id, 'member']
    );

    const project = await createTestProject(orgId, orgOwner.id, 'RBAC Test Project');
    projectId = project.id;

    // Add project member with limited access
    await query(
      `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
       VALUES ($1, $2, $3, $4)`,
      [projectId, projectMember.id, 'encrypted_key', ['dev']]
    );

    // Create sessions
    adminToken = await createTestSession(platformAdmin.id);
    ownerToken = await createTestSession(orgOwner.id);
    orgAdminToken = await createTestSession(orgAdmin.id);
    memberToken = await createTestSession(orgMember.id);
    projectMemberToken = await createTestSession(projectMember.id);
    outsiderToken = await createTestSession(outsider.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // USER MANAGEMENT RBAC
  // ============================================
  describe('User Management RBAC', () => {
    describe('GET /users', () => {
      it('should allow platform admin', async () => {
        const response = await request(app)
          .get('/users')
          .set(authHeaders(adminToken));
        assertSuccess(response);
      });

      it('should deny org owner', async () => {
        const response = await request(app)
          .get('/users')
          .set(authHeaders(ownerToken));
        assertForbidden(response);
      });

      it('should deny org admin', async () => {
        const response = await request(app)
          .get('/users')
          .set(authHeaders(orgAdminToken));
        assertForbidden(response);
      });

      it('should deny org member', async () => {
        const response = await request(app)
          .get('/users')
          .set(authHeaders(memberToken));
        assertForbidden(response);
      });

      it('should deny outsider', async () => {
        const response = await request(app)
          .get('/users')
          .set(authHeaders(outsiderToken));
        assertForbidden(response);
      });

      it('should deny unauthenticated', async () => {
        const response = await request(app).get('/users');
        assertUnauthorized(response);
      });
    });

    describe('POST /users', () => {
      it('should allow platform admin', async () => {
        const response = await request(app)
          .post('/users')
          .set(authHeaders(adminToken))
          .send({
            email: 'newuser@test.com',
            name: 'New User',
            password: 'SecurePass123!',
          });
        assertSuccess(response, 201);
      });

      it('should deny org owner', async () => {
        const response = await request(app)
          .post('/users')
          .set(authHeaders(ownerToken))
          .send({
            email: 'newuser@test.com',
            name: 'New User',
            password: 'SecurePass123!',
          });
        assertForbidden(response);
      });
    });

    describe('DELETE /users/:id', () => {
      it('should allow platform admin', async () => {
        const response = await request(app)
          .delete(`/users/${orgMember.id}`)
          .set(authHeaders(adminToken));
        assertSuccess(response);
      });

      it('should deny org owner', async () => {
        const response = await request(app)
          .delete(`/users/${orgMember.id}`)
          .set(authHeaders(ownerToken));
        assertForbidden(response);
      });
    });

    describe('GET /users/search', () => {
      it('should allow any authenticated user', async () => {
        const response = await request(app)
          .get('/users/search?email=test')
          .set(authHeaders(memberToken));
        assertSuccess(response);
      });

      it('should deny unauthenticated', async () => {
        const response = await request(app).get('/users/search?email=test');
        assertUnauthorized(response);
      });
    });
  });

  // ============================================
  // ORGANIZATION RBAC
  // ============================================
  describe('Organization RBAC', () => {
    describe('GET /orgs/:id', () => {
      it('should allow org owner', async () => {
        const response = await request(app)
          .get(`/orgs/${orgId}`)
          .set(authHeaders(ownerToken));
        assertSuccess(response);
      });

      it('should allow org admin', async () => {
        const response = await request(app)
          .get(`/orgs/${orgId}`)
          .set(authHeaders(orgAdminToken));
        assertSuccess(response);
      });

      it('should allow org member', async () => {
        const response = await request(app)
          .get(`/orgs/${orgId}`)
          .set(authHeaders(memberToken));
        assertSuccess(response);
      });

      it('should deny outsider', async () => {
        const response = await request(app)
          .get(`/orgs/${orgId}`)
          .set(authHeaders(outsiderToken));
        assertForbidden(response);
      });
    });

    describe('DELETE /orgs/:id', () => {
      it('should allow org owner only', async () => {
        const response = await request(app)
          .delete(`/orgs/${orgId}`)
          .set(authHeaders(ownerToken));
        assertSuccess(response);
      });

      it('should deny org admin', async () => {
        const response = await request(app)
          .delete(`/orgs/${orgId}`)
          .set(authHeaders(orgAdminToken));
        assertForbidden(response);
      });

      it('should deny org member', async () => {
        const response = await request(app)
          .delete(`/orgs/${orgId}`)
          .set(authHeaders(memberToken));
        assertForbidden(response);
      });

      it('should deny platform admin', async () => {
        const response = await request(app)
          .delete(`/orgs/${orgId}`)
          .set(authHeaders(adminToken));
        assertForbidden(response);
      });
    });

    describe('POST /orgs/:id/members', () => {
      it('should allow org owner', async () => {
        const newUser = await createTestUser();
        const response = await request(app)
          .post(`/orgs/${orgId}/members`)
          .set(authHeaders(ownerToken))
          .send({ userId: newUser.id, role: 'member' });
        assertSuccess(response, 201);
      });

      it('should allow org admin', async () => {
        const newUser = await createTestUser();
        const response = await request(app)
          .post(`/orgs/${orgId}/members`)
          .set(authHeaders(orgAdminToken))
          .send({ userId: newUser.id, role: 'member' });
        assertSuccess(response, 201);
      });

      it('should deny org member', async () => {
        const newUser = await createTestUser();
        const response = await request(app)
          .post(`/orgs/${orgId}/members`)
          .set(authHeaders(memberToken))
          .send({ userId: newUser.id, role: 'member' });
        assertForbidden(response);
      });
    });

    describe('POST /orgs/:id/transfer', () => {
      it('should allow org owner only', async () => {
        const response = await request(app)
          .post(`/orgs/${orgId}/transfer`)
          .set(authHeaders(ownerToken))
          .send({ newOwnerId: orgAdmin.id });
        assertSuccess(response);
      });

      it('should deny org admin', async () => {
        const response = await request(app)
          .post(`/orgs/${orgId}/transfer`)
          .set(authHeaders(orgAdminToken))
          .send({ newOwnerId: orgMember.id });
        assertForbidden(response);
      });
    });
  });

  // ============================================
  // PROJECT RBAC
  // ============================================
  describe('Project RBAC', () => {
    describe('POST /projects', () => {
      it('should allow org owner', async () => {
        const response = await request(app)
          .post('/projects')
          .set(authHeaders(ownerToken))
          .send({ name: 'New Project', orgId });
        assertSuccess(response, 201);
      });

      it('should allow org admin', async () => {
        const response = await request(app)
          .post('/projects')
          .set(authHeaders(orgAdminToken))
          .send({ name: 'Admin Project', orgId });
        assertSuccess(response, 201);
      });

      it('should deny org member', async () => {
        const response = await request(app)
          .post('/projects')
          .set(authHeaders(memberToken))
          .send({ name: 'Member Project', orgId });
        assertForbidden(response);
      });
    });

    describe('DELETE /projects/:id', () => {
      it('should allow org owner', async () => {
        const response = await request(app)
          .delete(`/projects/${projectId}`)
          .set(authHeaders(ownerToken));
        assertSuccess(response);
      });

      it('should deny org admin', async () => {
        const response = await request(app)
          .delete(`/projects/${projectId}`)
          .set(authHeaders(orgAdminToken));
        assertForbidden(response);
      });

      it('should deny project member', async () => {
        const response = await request(app)
          .delete(`/projects/${projectId}`)
          .set(authHeaders(projectMemberToken));
        assertForbidden(response);
      });
    });

    describe('POST /projects/:id/members', () => {
      it('should allow org owner', async () => {
        const newUser = await createTestUser();
        await query(
          'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
          [orgId, newUser.id, 'member']
        );

        const response = await request(app)
          .post(`/projects/${projectId}/members`)
          .set(authHeaders(ownerToken))
          .send({ userId: newUser.id, environments: ['dev'] });
        assertSuccess(response, 201);
      });

      it('should deny project member', async () => {
        const newUser = await createTestUser();
        const response = await request(app)
          .post(`/projects/${projectId}/members`)
          .set(authHeaders(projectMemberToken))
          .send({ userId: newUser.id, environments: ['dev'] });
        assertForbidden(response);
      });
    });
  });

  // ============================================
  // SECRET RBAC
  // ============================================
  describe('Secret RBAC', () => {
    describe('POST /projects/:projectId/secrets', () => {
      it('should allow project member in authorized environment', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(projectMemberToken))
          .send({
            key: 'DEV_KEY',
            value: 'dev_value',
            environment: 'dev',
          });
        assertSuccess(response, 201);
      });

      it('should deny project member in unauthorized environment', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(projectMemberToken))
          .send({
            key: 'PROD_KEY',
            value: 'prod_value',
            environment: 'prod',
          });
        assertForbidden(response);
      });

      it('should deny outsider', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(outsiderToken))
          .send({
            key: 'KEY',
            value: 'value',
            environment: 'dev',
          });
        assertForbidden(response);
      });
    });

    describe('GET /projects/:projectId/secrets/pull', () => {
      it('should allow project member', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/secrets/pull`)
          .set(authHeaders(projectMemberToken));
        assertSuccess(response);
      });

      it('should deny outsider', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/secrets/pull`)
          .set(authHeaders(outsiderToken));
        assertForbidden(response);
      });
    });
  });

  // ============================================
  // SESSION LOGS RBAC
  // ============================================
  describe('Session Logs RBAC', () => {
    describe('GET /session-logs', () => {
      it('should allow platform admin', async () => {
        const response = await request(app)
          .get('/session-logs')
          .set(authHeaders(adminToken));
        assertSuccess(response);
      });

      it('should allow org admin', async () => {
        const response = await request(app)
          .get('/session-logs')
          .set(authHeaders(orgAdminToken));
        assertSuccess(response);
      });

      it('should deny org member', async () => {
        const response = await request(app)
          .get('/session-logs')
          .set(authHeaders(memberToken));
        assertForbidden(response);
      });
    });

    describe('POST /session-logs/cleanup/run', () => {
      it('should allow platform admin only', async () => {
        const response = await request(app)
          .post('/session-logs/cleanup/run')
          .set(authHeaders(adminToken));
        assertSuccess(response);
      });

      it('should deny org owner', async () => {
        const response = await request(app)
          .post('/session-logs/cleanup/run')
          .set(authHeaders(ownerToken));
        assertForbidden(response);
      });

      it('should deny org admin', async () => {
        const response = await request(app)
          .post('/session-logs/cleanup/run')
          .set(authHeaders(orgAdminToken));
        assertForbidden(response);
      });
    });
  });

  // ============================================
  // ACCESS CONTROL RBAC
  // ============================================
  describe('Access Control RBAC', () => {
    describe('POST /access-presets', () => {
      it('should allow org admin', async () => {
        const response = await request(app)
          .post('/access-presets')
          .set(authHeaders(orgAdminToken))
          .send({ name: 'Dev Team', environments: ['dev'] });
        assertSuccess(response, 201);
      });

      it('should deny org member', async () => {
        const response = await request(app)
          .post('/access-presets')
          .set(authHeaders(memberToken))
          .send({ name: 'Team', environments: ['dev'] });
        assertForbidden(response);
      });
    });

    describe('POST /projects/:projectId/secret-requests/:id/approve', () => {
      let requestId: string;

      beforeEach(async () => {
        const secretResult = await query(
          `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
           VALUES ($1, 'prod', 'main', 'PROD_KEY', 'value', 'private')
           RETURNING id`,
          [projectId]
        );

        const result = await query(
          `INSERT INTO secret_access_requests (secret_id, user_id, reason, status, requested_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [secretResult.rows[0].id, projectMember.id, 'Need access', 'pending', new Date(), new Date(Date.now() + 60 * 60 * 1000)]
        );
        requestId = result.rows[0].id;
      });

      it('should allow org owner', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests/${requestId}/approve`)
          .set(authHeaders(ownerToken));
        assertSuccess(response);
      });

      it('should deny project member', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests/${requestId}/approve`)
          .set(authHeaders(projectMemberToken));
        assertForbidden(response);
      });
    });
  });

  // ============================================
  // INVITATION RBAC
  // ============================================
  describe('Invitation RBAC', () => {
    describe('POST /invitations/send', () => {
      it('should allow org owner', async () => {
        const response = await request(app)
          .post('/invitations/send')
          .set(authHeaders(ownerToken))
          .send({
            email: 'invite@test.com',
            orgId,
            role: 'member',
          });
        assertSuccess(response, 201);
      });

      it('should allow org admin', async () => {
        const response = await request(app)
          .post('/invitations/send')
          .set(authHeaders(orgAdminToken))
          .send({
            email: 'invite2@test.com',
            orgId,
            role: 'member',
          });
        assertSuccess(response, 201);
      });

      it('should deny org member', async () => {
        const response = await request(app)
          .post('/invitations/send')
          .set(authHeaders(memberToken))
          .send({
            email: 'invite3@test.com',
            orgId,
            role: 'member',
          });
        assertForbidden(response);
      });
    });
  });

  // ============================================
  // AUDIT LOGS RBAC
  // ============================================
  describe('Audit Logs RBAC', () => {
    describe('GET /audit-logs', () => {
      it('should allow any authenticated user', async () => {
        const response = await request(app)
          .get('/audit-logs')
          .set(authHeaders(memberToken));
        assertSuccess(response);
      });

      it('should deny unauthenticated', async () => {
        const response = await request(app).get('/audit-logs');
        assertUnauthorized(response);
      });
    });

    describe('GET /projects/:projectId/audit-logs/export', () => {
      it('should allow project member', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export?format=json`)
          .set(authHeaders(projectMemberToken));
        assertSuccess(response);
      });

      it('should deny outsider', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/audit-logs/export?format=json`)
          .set(authHeaders(outsiderToken));
        assertForbidden(response);
      });
    });
  });

  // ============================================
  // TOKEN VALIDATION TESTS
  // ============================================
  describe('Token Validation', () => {
    it('should reject invalid token format', async () => {
      const response = await request(app)
        .get('/users')
        .set({ Authorization: 'Bearer invalid-token' });
      assertUnauthorized(response);
    });

    it('should reject missing Bearer prefix', async () => {
      const response = await request(app)
        .get('/users')
        .set({ Authorization: adminToken });
      assertUnauthorized(response);
    });

    it('should reject empty token', async () => {
      const response = await request(app)
        .get('/users')
        .set({ Authorization: 'Bearer ' });
      assertUnauthorized(response);
    });

    it('should reject non-existent token', async () => {
      const fakeToken = crypto.randomBytes(32).toString('hex');
      const response = await request(app)
        .get('/users')
        .set({ Authorization: `Bearer ${fakeToken}` });
      assertUnauthorized(response);
    });
  });
});