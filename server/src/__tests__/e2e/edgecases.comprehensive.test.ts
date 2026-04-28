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
} from './setup';
import { query } from '../../db/db';

describe('Edge Cases Comprehensive Tests', () => {
  let user: any;
  let orgId: string;
  let projectId: string;
  let userToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    user = await createTestUser();
    const org = await createTestOrganization(user.id, 'Edge Case Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Edge Case Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // CONCURRENT OPERATIONS
  // ============================================
  describe('Concurrent Operations', () => {
    it('should handle concurrent org creation', async () => {
      const promises = Array(10).fill(null).map((_, i) =>
        request(app)
          .post('/orgs')
          .set(authHeaders(userToken))
          .send({ name: `Concurrent Org ${i}` })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(10);
    });

    it('should handle concurrent project creation', async () => {
      const promises = Array(10).fill(null).map((_, i) =>
        request(app)
          .post('/projects')
          .set(authHeaders(userToken))
          .send({ name: `Concurrent Project ${i}`, orgId })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(10);
    });

    it('should handle concurrent secret updates to same key', async () => {
      // Create initial secret
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'CONCURRENT_KEY', value: 'initial', environment: 'dev' });

      // Concurrent updates
      const promises = Array(10).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(userToken))
          .send({ key: 'CONCURRENT_KEY', value: `value_${i}`, environment: 'dev' })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(10);

      // Verify final state
      const listResponse = await request(app)
        .get(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken));

      const secret = listResponse.body.secrets.find((s: any) => s.key === 'CONCURRENT_KEY');
      expect(secret).toBeDefined();
    });

    it('should handle concurrent member additions', async () => {
      const users = await Promise.all(
        Array(5).fill(null).map(() => createTestUser())
      );

      // Add all to org first
      await Promise.all(
        users.map(u =>
          query(
            'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
            [orgId, u.id, 'member']
          )
        )
      );

      const promises = users.map(u =>
        request(app)
          .post(`/projects/${projectId}/members`)
          .set(authHeaders(userToken))
          .send({ userId: u.id, environments: ['dev'] })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(5);
    });

    it('should handle concurrent session creation', async () => {
      const promises = Array(10).fill(null).map(() =>
        request(app)
          .post('/auth/login')
          .send({ email: user.email, password: user.password })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(10);
    });

    it('should handle concurrent invitation sends', async () => {
      const promises = Array(5).fill(null).map((_, i) =>
        request(app)
          .post('/invitations/send')
          .set(authHeaders(userToken))
          .send({
            email: `concurrent${i}@test.com`,
            orgId,
            role: 'member',
          })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBeGreaterThan(0);
    });
  });

  // ============================================
  // DUPLICATE HANDLING
  // ============================================
  describe('Duplicate Handling', () => {
    it('should prevent duplicate org names', async () => {
      await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: 'Duplicate Org' });

      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: 'Duplicate Org' });

      expect(response.status).toBe(409);
    });

    it('should prevent duplicate project names in same org', async () => {
      await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'Duplicate Project', orgId });

      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'Duplicate Project', orgId });

      expect(response.status).toBe(409);
    });

    it('should allow same project name in different orgs', async () => {
      const org2 = await createTestOrganization(user.id, 'Org 2');

      await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'Same Name', orgId });

      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'Same Name', orgId: org2.id });

      assertSuccess(response, 201);
    });

    it('should prevent duplicate secret keys in same environment', async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'DUP_KEY', value: 'value1', environment: 'dev' });

      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'DUP_KEY', value: 'value2', environment: 'dev' });

      // Should update, not create duplicate
      assertSuccess(response, 200);
    });

    it('should allow same secret key in different environments', async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'SAME_KEY', value: 'dev_value', environment: 'dev' });

      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'SAME_KEY', value: 'prod_value', environment: 'prod' });

      assertSuccess(response, 201);
    });

    it('should prevent duplicate email registration', async () => {
      const email = 'duplicate@test.com';
      await request(app)
        .post('/auth/register')
        .send({ email, name: 'User 1', password: 'Pass123!' });

      const response = await request(app)
        .post('/auth/register')
        .send({ email, name: 'User 2', password: 'Pass123!' });

      expect(response.status).toBe(409);
    });

    it('should prevent duplicate org member', async () => {
      const newUser = await createTestUser();

      await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, role: 'member' });

      const response = await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, role: 'admin' });

      expect(response.status).toBe(409);
    });
  });

  // ============================================
  // BOUNDARY VALUES
  // ============================================
  describe('Boundary Values', () => {
    it('should handle minimum valid email length', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'a@b.c', name: 'Test', password: 'Pass123!' });

      assertSuccess(response, 201);
    });

    it('should handle maximum valid email length', async () => {
      const longEmail = 'a'.repeat(50) + '@' + 'b'.repeat(50) + '.com';
      const response = await request(app)
        .post('/auth/register')
        .send({ email: longEmail, name: 'Test', password: 'Pass123!' });

      // Should either accept or reject gracefully
      expect([201, 400]).toContain(response.status);
    });

    it('should handle minimum password length', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'min@test.com', name: 'Test', password: 'Pass1!' });

      // Should either accept or reject based on policy
      expect([201, 400]).toContain(response.status);
    });

    it('should handle very long secret value', async () => {
      const longValue = 'a'.repeat(50000);
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'LONG_VALUE', value: longValue, environment: 'dev' });

      // Should either accept or reject based on limits
      expect([201, 400]).toContain(response.status);
    });

    it('should handle zero-length arrays', async () => {
      const newUser = await createTestUser();
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [orgId, newUser.id, 'member']
      );

      const response = await request(app)
        .post(`/projects/${projectId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, environments: [] });

      expect(response.status).toBe(400);
    });

    it('should handle single-element arrays', async () => {
      const newUser = await createTestUser();
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [orgId, newUser.id, 'member']
      );

      const response = await request(app)
        .post(`/projects/${projectId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, environments: ['dev'] });

      assertSuccess(response, 201);
    });

    it('should handle maximum pagination limit', async () => {
      const response = await request(app)
        .get('/audit-logs?limit=1000')
        .set(authHeaders(userToken));

      assertSuccess(response);
      expect(response.body.logs.length).toBeLessThanOrEqual(1000);
    });

    it('should handle zero pagination offset', async () => {
      const response = await request(app)
        .get('/audit-logs?offset=0')
        .set(authHeaders(userToken));

      assertSuccess(response);
    });

    it('should handle large pagination offset', async () => {
      const response = await request(app)
        .get('/audit-logs?offset=999999')
        .set(authHeaders(userToken));

      assertSuccess(response);
      expect(response.body.logs).toEqual([]);
    });
  });

  // ============================================
  // UNICODE AND SPECIAL CHARACTERS
  // ============================================
  describe('Unicode and Special Characters', () => {
    it('should handle unicode in user name', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'unicode@test.com', name: '测试用户 🚀', password: 'Pass123!' });

      assertSuccess(response, 201);
      expect(response.body.user.name).toBe('测试用户 🚀');
    });

    it('should handle unicode in org name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: '组织 🏢' });

      assertSuccess(response, 201);
    });

    it('should handle unicode in project name', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'プロジェクト 📁', orgId });

      assertSuccess(response, 201);
    });

    it('should handle unicode in secret value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'UNICODE_KEY', value: '密码 🔐', environment: 'dev' });

      assertSuccess(response, 201);
    });

    it('should handle special characters in org name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: "Org & Co. - 'Test'" });

      assertSuccess(response, 201);
    });

    it('should handle newlines in secret value', async () => {
      const multilineValue = `line1
line2
line3`;
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'MULTILINE', value: multilineValue, environment: 'dev' });

      assertSuccess(response, 201);
    });

    it('should handle tabs in secret value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'TAB_KEY', value: 'value\twith\ttabs', environment: 'dev' });

      assertSuccess(response, 201);
    });

    it('should handle quotes in secret value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'QUOTE_KEY', value: 'value "with" \'quotes\'', environment: 'dev' });

      assertSuccess(response, 201);
    });
  });

  // ============================================
  // NULL AND UNDEFINED HANDLING
  // ============================================
  describe('Null and Undefined Handling', () => {
    it('should handle null in optional fields', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'NULL_KEY', value: 'value', environment: 'dev', branch: null });

      assertSuccess(response, 201);
    });

    it('should reject null in required fields', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: null, value: 'value', environment: 'dev' });

      expect(response.status).toBe(400);
    });

    it('should handle undefined in optional fields', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'UNDEF_KEY', value: 'value', environment: 'dev', branch: undefined });

      assertSuccess(response, 201);
    });
  });

  // ============================================
  // IDEMPOTENCY
  // ============================================
  describe('Idempotency', () => {
    it('should be idempotent for secret upsert', async () => {
      const payload = { key: 'IDEM_KEY', value: 'value', environment: 'dev' };

      const response1 = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send(payload);

      const response2 = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send(payload);

      assertSuccess(response1, 201);
      assertSuccess(response2, 200);

      // Verify only one secret exists
      const listResponse = await request(app)
        .get(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken));

      const secrets = listResponse.body.secrets.filter((s: any) => s.key === 'IDEM_KEY');
      expect(secrets.length).toBe(1);
    });

    it('should be idempotent for invitation acceptance', async () => {
      const inviteResponse = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({ email: 'idem@test.com', orgId, role: 'member' });

      const invitationId = inviteResponse.body.invitation.id;

      const newUser = await createTestUser({ email: 'idem@test.com' });
      const newUserToken = await createTestSession(newUser.id);

      const accept1 = await request(app)
        .post('/invitations/accept')
        .set(authHeaders(newUserToken))
        .send({ invitationId });

      const accept2 = await request(app)
        .post('/invitations/accept')
        .set(authHeaders(newUserToken))
        .send({ invitationId });

      assertSuccess(accept1);
      expect(accept2.status).toBe(400); // Already accepted
    });
  });

  // ============================================
  // CASCADING DELETES
  // ============================================
  describe('Cascading Deletes', () => {
    it('should cascade delete projects when org deleted', async () => {
      const response = await request(app)
        .delete(`/orgs/${orgId}`)
        .set(authHeaders(userToken));

      assertSuccess(response);

      // Verify projects deleted
      const verify = await query('SELECT * FROM projects WHERE org_id = $1', [orgId]);
      expect(verify.rows.length).toBe(0);
    });

    it('should cascade delete secrets when project deleted', async () => {
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'CASCADE_KEY', 'value', 'private')`,
        [projectId]
      );

      await request(app)
        .delete(`/projects/${projectId}`)
        .set(authHeaders(userToken));

      // Verify secrets deleted
      const verify = await query('SELECT * FROM secrets WHERE project_id = $1', [projectId]);
      expect(verify.rows.length).toBe(0);
    });

    it('should cascade delete secret versions when secret deleted', async () => {
      const secretResult = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'VERSION_KEY', 'value', 'private')
         RETURNING id`,
        [projectId]
      );
      const secretId = secretResult.rows[0].id;

      await query(
        `INSERT INTO secret_versions (secret_id, version, key, value, environment, branch, visibility)
         VALUES ($1, 1, 'VERSION_KEY', 'v1', 'dev', 'main', 'private')`,
        [secretId]
      );

      await request(app)
        .delete(`/projects/${projectId}/secrets/${secretId}`)
        .set(authHeaders(userToken));

      // Verify versions deleted
      const verify = await query('SELECT * FROM secret_versions WHERE secret_id = $1', [secretId]);
      expect(verify.rows.length).toBe(0);
    });
  });

  // ============================================
  // STALE DATA HANDLING
  // ============================================
  describe('Stale Data Handling', () => {
    it('should handle deleted project access', async () => {
      const projectIdCopy = projectId;

      await request(app)
        .delete(`/projects/${projectId}`)
        .set(authHeaders(userToken));

      const response = await request(app)
        .get(`/projects/${projectIdCopy}`)
        .set(authHeaders(userToken));

      expect(response.status).toBe(404);
    });

    it('should handle deleted secret access', async () => {
      const secretResult = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'STALE_KEY', 'value', 'private')
         RETURNING id`,
        [projectId]
      );
      const secretId = secretResult.rows[0].id;

      await request(app)
        .delete(`/projects/${projectId}/secrets/${secretId}`)
        .set(authHeaders(userToken));

      const response = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/versions`)
        .set(authHeaders(userToken));

      expect(response.status).toBe(404);
    });
  });
});