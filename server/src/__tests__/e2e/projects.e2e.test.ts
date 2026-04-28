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

describe('Projects E2E Tests', () => {
  let admin: any;
  let orgOwner: any;
  let regularUser: any;
  let orgId: string;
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

    // Create users
    admin = await createTestUser({ isPlatformAdmin: true });
    orgOwner = await createTestUser();
    regularUser = await createTestUser();

    // Create org and add members
    const org = await createTestOrganization(orgOwner.id, 'Test Org');
    orgId = org.id;

    // Add regular user as member
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, regularUser.id, 'member']
    );

    // Create sessions
    adminToken = await createTestSession(admin.id);
    ownerToken = await createTestSession(orgOwner.id);
    userToken = await createTestSession(regularUser.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // CREATE PROJECT
  // ============================================
  describe('POST /projects', () => {
    it('should create project as org owner', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(ownerToken))
        .send({
          name: 'New Project',
          orgId,
        });

      assertSuccess(response, 201);
      expect(response.body.project).toHaveProperty('id');
      expect(response.body.project.name).toBe('New Project');
      expect(response.body.project.org_id).toBe(orgId);
    });

    it('should create project as org admin', async () => {
      // Make user an admin
      await query(
        'UPDATE organization_members SET role = $1 WHERE org_id = $2 AND user_id = $3',
        ['admin', orgId, regularUser.id]
      );

      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({
          name: 'Admin Project',
          orgId,
        });

      assertSuccess(response, 201);
    });

    it('should reject project creation as regular member', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({
          name: 'Member Project',
          orgId,
        });

      assertForbidden(response);
    });

    it('should reject project creation without orgId', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(ownerToken))
        .send({
          name: 'No Org Project',
        });

      assertValidationError(response);
    });

    it('should reject project creation with invalid orgId', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(ownerToken))
        .send({
          name: 'Invalid Org',
          orgId: '00000000-0000-0000-0000-000000000000',
        });

      assertNotFound(response);
    });

    it('should reject duplicate project name in same org', async () => {
      await createTestProject(orgId, orgOwner.id, 'Duplicate Project');

      const response = await request(app)
        .post('/projects')
        .set(authHeaders(ownerToken))
        .send({
          name: 'Duplicate Project',
          orgId,
        });

      expect(response.status).toBe(409);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app)
        .post('/projects')
        .send({
          name: 'Unauth Project',
          orgId,
        });

      assertUnauthorized(response);
    });

    it('should handle very long project name', async () => {
      const longName = 'a'.repeat(300);
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(ownerToken))
        .send({
          name: longName,
          orgId,
        });

      assertValidationError(response);
    });

    it('should handle SQL injection in project name', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(ownerToken))
        .send({
          name: "Test'; DROP TABLE projects; --",
          orgId,
        });

      // Should either sanitize or reject
      if (response.status === 201) {
        expect(response.body.project.name).not.toContain('DROP TABLE');
      } else {
        assertValidationError(response);
      }
    });
  });

  // ============================================
  // LIST PROJECTS
  // ============================================
  describe('GET /projects', () => {
    it('should list projects for org member', async () => {
      await createTestProject(orgId, orgOwner.id, 'Project 1');
      await createTestProject(orgId, orgOwner.id, 'Project 2');

      const response = await request(app)
        .get('/projects')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.projects.length).toBeGreaterThanOrEqual(2);
    });

    it('should list projects for regular member', async () => {
      await createTestProject(orgId, orgOwner.id, 'Member Project');

      const response = await request(app)
        .get('/projects')
        .set(authHeaders(userToken));

      assertSuccess(response);
    });

    it('should filter projects by orgId', async () => {
      const otherOrg = await createTestOrganization(admin.id, 'Other Org');
      await createTestProject(orgId, orgOwner.id, 'Org Project');
      await createTestProject(otherOrg.id, admin.id, 'Other Org Project');

      const response = await request(app)
        .get(`/projects?orgId=${orgId}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.projects.every((p: any) => p.org_id === orgId)).toBe(true);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).get('/projects');
      assertUnauthorized(response);
    });
  });

  // ============================================
  // GET PROJECT BY KEY
  // ============================================
  describe('GET /projects/by-key/:projectKey', () => {
    it('should get project by key', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Key Project');

      const response = await request(app)
        .get(`/projects/by-key/${project.projectKey}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.project.name).toBe('Key Project');
    });

    it('should return 404 for invalid key', async () => {
      const response = await request(app)
        .get('/projects/by-key/invalid-key-12345')
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });
  });

  // ============================================
  // GET PROJECT
  // ============================================
  describe('GET /projects/:id', () => {
    it('should get project details', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Details Project');

      const response = await request(app)
        .get(`/projects/${project.id}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.project.name).toBe('Details Project');
      expect(response.body).toHaveProperty('members');
    });

    it('should return 404 for non-existent project', async () => {
      const response = await request(app)
        .get('/projects/00000000-0000-0000-0000-000000000000')
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });

    it('should reject access to project in other org', async () => {
      const otherOrg = await createTestOrganization(admin.id, 'Other Org');
      const otherProject = await createTestProject(otherOrg.id, admin.id, 'Other Project');

      const response = await request(app)
        .get(`/projects/${otherProject.id}`)
        .set(authHeaders(ownerToken));

      assertForbidden(response);
    });
  });

  // ============================================
  // UPDATE PROJECT
  // ============================================
  describe('PUT /projects/:id', () => {
    it('should update project as owner', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Update Project');

      const response = await request(app)
        .put(`/projects/${project.id}`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Updated Project Name',
        });

      assertSuccess(response);
      expect(response.body.project.name).toBe('Updated Project Name');
    });

    it('should update project as admin', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Admin Update');
      
      // Make user an admin
      await query(
        'UPDATE organization_members SET role = $1 WHERE org_id = $2 AND user_id = $3',
        ['admin', orgId, regularUser.id]
      );

      const response = await request(app)
        .put(`/projects/${project.id}`)
        .set(authHeaders(userToken))
        .send({
          name: 'Admin Updated',
        });

      assertSuccess(response);
    });

    it('should reject update as regular member', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Member Update');

      const response = await request(app)
        .put(`/projects/${project.id}`)
        .set(authHeaders(userToken))
        .send({
          name: 'Should Fail',
        });

      assertForbidden(response);
    });

    it('should reject update with invalid project id', async () => {
      const response = await request(app)
        .put('/projects/00000000-0000-0000-0000-000000000000')
        .set(authHeaders(ownerToken))
        .send({
          name: 'Invalid',
        });

      assertNotFound(response);
    });
  });

  // ============================================
  // DELETE PROJECT
  // ============================================
  describe('DELETE /projects/:id', () => {
    it('should delete project as owner', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Delete Project');

      const response = await request(app)
        .delete(`/projects/${project.id}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);

      // Verify deletion
      const verify = await query('SELECT * FROM projects WHERE id = $1', [project.id]);
      expect(verify.rows.length).toBe(0);
    });

    it('should reject delete as admin', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Admin Delete');
      
      await query(
        'UPDATE organization_members SET role = $1 WHERE org_id = $2 AND user_id = $3',
        ['admin', orgId, regularUser.id]
      );

      const response = await request(app)
        .delete(`/projects/${project.id}`)
        .set(authHeaders(userToken));

      assertForbidden(response);
    });

    it('should reject delete as member', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Member Delete');

      const response = await request(app)
        .delete(`/projects/${project.id}`)
        .set(authHeaders(userToken));

      assertForbidden(response);
    });

    it('should cascade delete secrets when project deleted', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Cascade Project');
      
      // Add a secret
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'TEST_KEY', 'test_value', 'private')`,
        [project.id]
      );

      const response = await request(app)
        .delete(`/projects/${project.id}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);

      // Verify secrets deleted
      const verify = await query('SELECT * FROM secrets WHERE project_id = $1', [project.id]);
      expect(verify.rows.length).toBe(0);
    });
  });

  // ============================================
  // PROJECT MEMBERS
  // ============================================
  describe('POST /projects/:id/members', () => {
    it('should add member to project', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Member Project');
      const newUser = await createTestUser();

      const response = await request(app)
        .post(`/projects/${project.id}/members`)
        .set(authHeaders(ownerToken))
        .send({
          userId: newUser.id,
          environments: ['dev', 'staging'],
        });

      assertSuccess(response, 201);
      expect(response.body.member).toHaveProperty('user_id');
    });

    it('should reject adding member as non-owner', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'No Add Project');
      const newUser = await createTestUser();

      const response = await request(app)
        .post(`/projects/${project.id}/members`)
        .set(authHeaders(userToken))
        .send({
          userId: newUser.id,
          environments: ['dev'],
        });

      assertForbidden(response);
    });

    it('should reject adding non-existent user', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Fake User Project');

      const response = await request(app)
        .post(`/projects/${project.id}/members`)
        .set(authHeaders(ownerToken))
        .send({
          userId: '00000000-0000-0000-0000-000000000000',
          environments: ['dev'],
        });

      assertNotFound(response);
    });
  });

  describe('DELETE /projects/:id/members/:userId', () => {
    it('should remove member from project', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Remove Project');
      const memberUser = await createTestUser();

      // Add member first
      await query(
        `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
         VALUES ($1, $2, $3, $4)`,
        [project.id, memberUser.id, 'encrypted_key', ['dev']]
      );

      const response = await request(app)
        .delete(`/projects/${project.id}/members/${memberUser.id}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);

      // Verify removal
      const verify = await query(
        'SELECT * FROM project_members WHERE project_id = $1 AND user_id = $2',
        [project.id, memberUser.id]
      );
      expect(verify.rows.length).toBe(0);
    });

    it('should reject removing self as owner', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Self Remove');

      const response = await request(app)
        .delete(`/projects/${project.id}/members/${orgOwner.id}`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(400);
    });
  });

  // ============================================
  // PROJECT WEBHOOKS
  // ============================================
  describe('POST /projects/:id/webhooks', () => {
    it('should add webhook to project', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Webhook Project');

      const response = await request(app)
        .post(`/projects/${project.id}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          url: 'https://example.com/webhook',
          events: ['secret.created', 'secret.updated'],
        });

      assertSuccess(response, 201);
      expect(response.body.webhook).toHaveProperty('id');
    });

    it('should reject webhook with invalid URL', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Invalid Webhook');

      const response = await request(app)
        .post(`/projects/${project.id}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          url: 'not-a-url',
          events: ['secret.created'],
        });

      assertValidationError(response);
    });

    it('should reject webhook as non-owner', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'No Webhook');

      const response = await request(app)
        .post(`/projects/${project.id}/webhooks`)
        .set(authHeaders(userToken))
        .send({
          url: 'https://example.com/webhook',
          events: ['secret.created'],
        });

      assertForbidden(response);
    });
  });

  // ============================================
  // SECURITY TESTS
  // ============================================
  describe('Security Tests', () => {
    it('should prevent IDOR on project access', async () => {
      const otherOrg = await createTestOrganization(admin.id, 'Other Org');
      const otherProject = await createTestProject(otherOrg.id, admin.id, 'Other');

      const response = await request(app)
        .get(`/projects/${otherProject.id}`)
        .set(authHeaders(ownerToken));

      assertForbidden(response);
    });

    it('should handle concurrent project updates', async () => {
      const project = await createTestProject(orgId, orgOwner.id, 'Concurrent Project');

      // Simulate concurrent updates
      const promises = [
        request(app)
          .put(`/projects/${project.id}`)
          .set(authHeaders(ownerToken))
          .send({ name: 'Update 1' }),
        request(app)
          .put(`/projects/${project.id}`)
          .set(authHeaders(ownerToken))
          .send({ name: 'Update 2' }),
        request(app)
          .put(`/projects/${project.id}`)
          .set(authHeaders(ownerToken))
          .send({ name: 'Update 3' }),
      ];

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(3);
    });
  });
});