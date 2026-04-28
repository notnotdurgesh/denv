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
  randomEmail,
  randomString,
} from './setup';
import { query } from '../../db/db';

describe('Organizations E2E Tests', () => {
  let admin: any;
  let user1: any;
  let user2: any;
  let adminToken: string;
  let user1Token: string;
  let user2Token: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    admin = await createTestUser({ isPlatformAdmin: true });
    user1 = await createTestUser();
    user2 = await createTestUser();

    adminToken = await createTestSession(admin.id);
    user1Token = await createTestSession(user1.id);
    user2Token = await createTestSession(user2.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // LIST ORGANIZATIONS
  // ============================================
  describe('GET /orgs', () => {
    it('should list organizations for user', async () => {
      const org1 = await createTestOrganization(user1.id, 'Org One');
      const org2 = await createTestOrganization(user1.id, 'Org Two');

      const response = await request(app)
        .get('/orgs')
        .set(authHeaders(user1Token));

      assertSuccess(response);
      expect(response.body.orgs.length).toBeGreaterThanOrEqual(2);
      expect(response.body.orgs.some((o: any) => o.id === org1.id)).toBe(true);
      expect(response.body.orgs.some((o: any) => o.id === org2.id)).toBe(true);
    });

    it('should list empty for user with no orgs', async () => {
      const response = await request(app)
        .get('/orgs')
        .set(authHeaders(user1Token));

      assertSuccess(response);
      expect(response.body.orgs).toEqual([]);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).get('/orgs');
      assertUnauthorized(response);
    });
  });

  // ============================================
  // CREATE ORGANIZATION
  // ============================================
  describe('POST /orgs', () => {
    it('should create organization', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({
          name: 'New Organization',
        });

      assertSuccess(response, 201);
      expect(response.body.organization).toHaveProperty('id');
      expect(response.body.organization.name).toBe('New Organization');
    });

    it('should create organization with valid data', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({
          name: 'Valid Org',
        });

      assertSuccess(response, 201);
    });

    it('should reject organization without name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({});

      assertValidationError(response);
    });

    it('should reject duplicate organization name', async () => {
      await createTestOrganization(user1.id, 'Duplicate Org');

      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({
          name: 'Duplicate Org',
        });

      expect(response.status).toBe(409);
    });

    it('should reject very long organization name', async () => {
      const longName = 'a'.repeat(300);
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({
          name: longName,
        });

      assertValidationError(response);
    });

    it('should reject SQL injection in name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({
          name: "Org'; DROP TABLE organizations; --",
        });

      if (response.status === 201) {
        expect(response.body.organization.name).not.toContain('DROP TABLE');
      } else {
        assertValidationError(response);
      }
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app)
        .post('/orgs')
        .send({
          name: 'Unauth Org',
        });

      assertUnauthorized(response);
    });
  });

  // ============================================
  // GET ORGANIZATION
  // ============================================
  describe('GET /orgs/:id', () => {
    it('should get organization details as owner', async () => {
      const org = await createTestOrganization(user1.id, 'Details Org');

      const response = await request(app)
        .get(`/orgs/${org.id}`)
        .set(authHeaders(user1Token));

      assertSuccess(response);
      expect(response.body.organization.name).toBe('Details Org');
      expect(response.body).toHaveProperty('members');
    });

    it('should get organization details as member', async () => {
      const org = await createTestOrganization(user1.id, 'Member Org');
      
      // Add user2 as member
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'member']
      );

      const response = await request(app)
        .get(`/orgs/${org.id}`)
        .set(authHeaders(user2Token));

      assertSuccess(response);
    });

    it('should return 404 for non-existent org', async () => {
      const response = await request(app)
        .get('/orgs/00000000-0000-0000-0000-000000000000')
        .set(authHeaders(user1Token));

      assertNotFound(response);
    });

    it('should reject access to org user is not member of', async () => {
      const org = await createTestOrganization(user2.id, 'Private Org');

      const response = await request(app)
        .get(`/orgs/${org.id}`)
        .set(authHeaders(user1Token));

      assertForbidden(response);
    });
  });

  // ============================================
  // DELETE ORGANIZATION
  // ============================================
  describe('DELETE /orgs/:id', () => {
    it('should delete organization as owner', async () => {
      const org = await createTestOrganization(user1.id, 'Delete Org');

      const response = await request(app)
        .delete(`/orgs/${org.id}`)
        .set(authHeaders(user1Token));

      assertSuccess(response);

      // Verify deletion
      const verify = await query('SELECT * FROM organizations WHERE id = $1', [org.id]);
      expect(verify.rows.length).toBe(0);
    });

    it('should reject delete as admin', async () => {
      const org = await createTestOrganization(user1.id, 'Admin Delete');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'admin']
      );

      const response = await request(app)
        .delete(`/orgs/${org.id}`)
        .set(authHeaders(user2Token));

      assertForbidden(response);
    });

    it('should reject delete as member', async () => {
      const org = await createTestOrganization(user1.id, 'Member Delete');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'member']
      );

      const response = await request(app)
        .delete(`/orgs/${org.id}`)
        .set(authHeaders(user2Token));

      assertForbidden(response);
    });

    it('should reject delete as platform admin', async () => {
      const org = await createTestOrganization(user1.id, 'Platform Delete');

      const response = await request(app)
        .delete(`/orgs/${org.id}`)
        .set(authHeaders(adminToken));

      assertForbidden(response);
    });

    it('should cascade delete projects when org deleted', async () => {
      const org = await createTestOrganization(user1.id, 'Cascade Org');
      await createTestProject(org.id, user1.id, 'Project 1');
      await createTestProject(org.id, user1.id, 'Project 2');

      const response = await request(app)
        .delete(`/orgs/${org.id}`)
        .set(authHeaders(user1Token));

      assertSuccess(response);

      // Verify projects deleted
      const verify = await query('SELECT * FROM projects WHERE org_id = $1', [org.id]);
      expect(verify.rows.length).toBe(0);
    });
  });

  // ============================================
  // TRANSFER ORGANIZATION OWNERSHIP
  // ============================================
  describe('POST /orgs/:id/transfer', () => {
    it('should transfer ownership as owner', async () => {
      const org = await createTestOrganization(user1.id, 'Transfer Org');
      
      // Add user2 as admin
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'admin']
      );

      const response = await request(app)
        .post(`/orgs/${org.id}/transfer`)
        .set(authHeaders(user1Token))
        .send({
          newOwnerId: user2.id,
        });

      assertSuccess(response);

      // Verify transfer
      const verify = await query(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [org.id, user2.id]
      );
      expect(verify.rows[0].role).toBe('owner');
    });

    it('should reject transfer as admin', async () => {
      const org = await createTestOrganization(user1.id, 'Admin Transfer');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'admin']
      );

      const response = await request(app)
        .post(`/orgs/${org.id}/transfer`)
        .set(authHeaders(user2Token))
        .send({
          newOwnerId: user2.id,
        });

      assertForbidden(response);
    });

    it('should reject transfer to non-member', async () => {
      const org = await createTestOrganization(user1.id, 'Non-member Transfer');

      const response = await request(app)
        .post(`/orgs/${org.id}/transfer`)
        .set(authHeaders(user1Token))
        .send({
          newOwnerId: user2.id,
        });

      assertNotFound(response);
    });

    it('should reject transfer to invalid user', async () => {
      const org = await createTestOrganization(user1.id, 'Invalid Transfer');

      const response = await request(app)
        .post(`/orgs/${org.id}/transfer`)
        .set(authHeaders(user1Token))
        .send({
          newOwnerId: '00000000-0000-0000-0000-000000000000',
        });

      assertNotFound(response);
    });
  });

  // ============================================
  // ADD ORGANIZATION MEMBER
  // ============================================
  describe('POST /orgs/:id/members', () => {
    it('should add member as owner', async () => {
      const org = await createTestOrganization(user1.id, 'Add Member Org');

      const response = await request(app)
        .post(`/orgs/${org.id}/members`)
        .set(authHeaders(user1Token))
        .send({
          userId: user2.id,
          role: 'member',
        });

      assertSuccess(response, 201);
      expect(response.body.member).toHaveProperty('user_id');
    });

    it('should add admin as owner', async () => {
      const org = await createTestOrganization(user1.id, 'Add Admin Org');

      const response = await request(app)
        .post(`/orgs/${org.id}/members`)
        .set(authHeaders(user1Token))
        .send({
          userId: user2.id,
          role: 'admin',
        });

      assertSuccess(response, 201);
    });

    it('should add member as admin', async () => {
      const org = await createTestOrganization(user1.id, 'Admin Add Org');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'admin']
      );

      const newUser = await createTestUser();

      const response = await request(app)
        .post(`/orgs/${org.id}/members`)
        .set(authHeaders(user2Token))
        .send({
          userId: newUser.id,
          role: 'member',
        });

      assertSuccess(response, 201);
    });

    it('should reject add member as member', async () => {
      const org = await createTestOrganization(user1.id, 'Member Add Org');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'member']
      );

      const newUser = await createTestUser();

      const response = await request(app)
        .post(`/orgs/${org.id}/members`)
        .set(authHeaders(user2Token))
        .send({
          userId: newUser.id,
          role: 'member',
        });

      assertForbidden(response);
    });

    it('should reject adding existing member', async () => {
      const org = await createTestOrganization(user1.id, 'Existing Member Org');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'member']
      );

      const response = await request(app)
        .post(`/orgs/${org.id}/members`)
        .set(authHeaders(user1Token))
        .send({
          userId: user2.id,
          role: 'admin',
        });

      expect(response.status).toBe(409);
    });

    it('should reject invalid role', async () => {
      const org = await createTestOrganization(user1.id, 'Invalid Role Org');

      const response = await request(app)
        .post(`/orgs/${org.id}/members`)
        .set(authHeaders(user1Token))
        .send({
          userId: user2.id,
          role: 'invalid_role',
        });

      assertValidationError(response);
    });

    it('should reject adding non-existent user', async () => {
      const org = await createTestOrganization(user1.id, 'Non-existent User Org');

      const response = await request(app)
        .post(`/orgs/${org.id}/members`)
        .set(authHeaders(user1Token))
        .send({
          userId: '00000000-0000-0000-0000-000000000000',
          role: 'member',
        });

      assertNotFound(response);
    });
  });

  // ============================================
  // REMOVE ORGANIZATION MEMBER
  // ============================================
  describe('DELETE /orgs/:id/members/:userId', () => {
    it('should remove member as owner', async () => {
      const org = await createTestOrganization(user1.id, 'Remove Member Org');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'member']
      );

      const response = await request(app)
        .delete(`/orgs/${org.id}/members/${user2.id}`)
        .set(authHeaders(user1Token));

      assertSuccess(response);

      // Verify removal
      const verify = await query(
        'SELECT * FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [org.id, user2.id]
      );
      expect(verify.rows.length).toBe(0);
    });

    it('should remove admin as owner', async () => {
      const org = await createTestOrganization(user1.id, 'Remove Admin Org');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'admin']
      );

      const response = await request(app)
        .delete(`/orgs/${org.id}/members/${user2.id}`)
        .set(authHeaders(user1Token));

      assertSuccess(response);
    });

    it('should remove member as admin', async () => {
      const org = await createTestOrganization(user1.id, 'Admin Remove Org');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'admin']
      );

      const newUser = await createTestUser();
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, newUser.id, 'member']
      );

      const response = await request(app)
        .delete(`/orgs/${org.id}/members/${newUser.id}`)
        .set(authHeaders(user2Token));

      assertSuccess(response);
    });

    it('should reject member removing other member', async () => {
      const org = await createTestOrganization(user1.id, 'Member Remove Org');
      
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, user2.id, 'member']
      );

      const newUser = await createTestUser();
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [org.id, newUser.id, 'member']
      );

      const response = await request(app)
        .delete(`/orgs/${org.id}/members/${newUser.id}`)
        .set(authHeaders(user2Token));

      assertForbidden(response);
    });

    it('should reject removing owner', async () => {
      const org = await createTestOrganization(user1.id, 'Remove Owner Org');

      const response = await request(app)
        .delete(`/orgs/${org.id}/members/${user1.id}`)
        .set(authHeaders(user1Token));

      expect(response.status).toBe(400);
    });

    it('should reject removing non-member', async () => {
      const org = await createTestOrganization(user1.id, 'Non-member Remove Org');

      const response = await request(app)
        .delete(`/orgs/${org.id}/members/${user2.id}`)
        .set(authHeaders(user1Token));

      assertNotFound(response);
    });
  });

  // ============================================
  // EDGE CASES
  // ============================================
  describe('Edge Cases', () => {
    it('should handle concurrent org creation', async () => {
      const promises = [
        request(app).post('/orgs').set(authHeaders(user1Token)).send({ name: 'Concurrent 1' }),
        request(app).post('/orgs').set(authHeaders(user1Token)).send({ name: 'Concurrent 2' }),
        request(app).post('/orgs').set(authHeaders(user1Token)).send({ name: 'Concurrent 3' }),
      ];

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(3);
    });

    it('should handle unicode in org name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({
          name: '组织 🚀',
        });

      assertSuccess(response, 201);
    });

    it('should handle special characters in org name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(user1Token))
        .send({
          name: "Org & Co. - 'Test'",
        });

      assertSuccess(response, 201);
    });
  });
});