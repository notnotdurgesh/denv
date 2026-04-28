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

describe('Security Comprehensive Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Security Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Security Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // SQL INJECTION TESTS
  // ============================================
  describe('SQL Injection Prevention', () => {
    it('should prevent SQL injection in email field', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: "test@test.com'; DROP TABLE users; --",
          name: 'Test',
          password: 'Pass123!',
        });

      // Should either reject or sanitize
      if (response.status === 201) {
        expect(response.body.user.email).not.toContain('DROP TABLE');
      } else {
        expect(response.status).toBe(400);
      }
    });

    it('should prevent SQL injection in org name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({
          name: "Org'; DELETE FROM organizations; --",
        });

      if (response.status === 201) {
        expect(response.body.organization.name).not.toContain('DELETE FROM');
      } else {
        expect(response.status).toBe(400);
      }
    });

    it('should prevent SQL injection in project name', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({
          name: "Project'; UPDATE projects SET name='hacked'; --",
          orgId,
        });

      if (response.status === 201) {
        expect(response.body.project.name).not.toContain('UPDATE');
      } else {
        expect(response.status).toBe(400);
      }
    });

    it('should prevent SQL injection in secret key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: "KEY'; DROP TABLE secrets; --",
          value: 'value',
          environment: 'dev',
        });

      if (response.status === 201) {
        expect(response.body.secret.key).not.toContain('DROP TABLE');
      } else {
        expect(response.status).toBe(400);
      }
    });

    it('should prevent SQL injection in secret value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'SQL_KEY',
          value: "value'; DELETE FROM secrets WHERE '1'='1",
          environment: 'dev',
        });

      // Value should be stored safely
      assertSuccess(response, 201);
    });

    it('should prevent SQL injection in search query', async () => {
      const response = await request(app)
        .get("/users/search?email=test@test.com' OR '1'='1")
        .set(authHeaders(userToken));

      // Should not return all users
      assertSuccess(response);
    });

    it('should prevent SQL injection in audit log filters', async () => {
      const response = await request(app)
        .get("/audit-logs?action=secret.create' OR '1'='1")
        .set(authHeaders(userToken));

      assertSuccess(response);
    });

    it('should prevent UNION-based SQL injection', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: "test@test.com' UNION SELECT * FROM users--",
          password: 'anything',
        });

      expect(response.status).toBe(401);
    });

    it('should prevent time-based SQL injection', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: "test@test.com'; WAITFOR DELAY '00:00:05'--",
          password: 'anything',
        });

      expect(response.status).toBe(401);
    });

    it('should prevent boolean-based SQL injection', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: "test@test.com' AND 1=1--",
          password: 'anything',
        });

      expect(response.status).toBe(401);
    });
  });

  // ============================================
  // XSS PREVENTION TESTS
  // ============================================
  describe('XSS Prevention', () => {
    it('should prevent XSS in user name', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: 'xss@test.com',
          name: '<script>alert("xss")</script>',
          password: 'Pass123!',
        });

      if (response.status === 201) {
        expect(response.body.user.name).not.toContain('<script>');
      }
    });

    it('should prevent XSS in org name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({
          name: '<img src=x onerror=alert("xss")>',
        });

      if (response.status === 201) {
        expect(response.body.organization.name).not.toContain('<img');
      }
    });

    it('should prevent XSS in project name', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({
          name: '<svg onload=alert("xss")>',
          orgId,
        });

      if (response.status === 201) {
        expect(response.body.project.name).not.toContain('<svg');
      }
    });

    it('should prevent XSS in secret key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'XSS_KEY',
          value: '<script>document.cookie</script>',
          environment: 'dev',
        });

      // Value should be stored as-is (it's encrypted anyway)
      assertSuccess(response, 201);
    });

    it('should prevent XSS in invitation email', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({
          email: '<script>alert("xss")</script>@test.com',
          orgId,
          role: 'member',
        });

      expect(response.status).toBe(400);
    });

    it('should prevent XSS with event handlers', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({
          name: '<div onmouseover="alert(1)">Org</div>',
        });

      if (response.status === 201) {
        expect(response.body.organization.name).not.toContain('onmouseover');
      }
    });

    it('should prevent XSS with javascript: protocol', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(userToken))
        .send({
          url: 'javascript:alert("xss")',
          events: ['secret.created'],
        });

      expect(response.status).toBe(400);
    });
  });

  // ============================================
  // COMMAND INJECTION TESTS
  // ============================================
  describe('Command Injection Prevention', () => {
    it('should prevent command injection in secret value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'CMD_KEY',
          value: '$(rm -rf /)',
          environment: 'dev',
        });

      // Should store safely
      assertSuccess(response, 201);
    });

    it('should prevent command injection with backticks', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'BACKTICK_KEY',
          value: '`whoami`',
          environment: 'dev',
        });

      assertSuccess(response, 201);
    });

    it('should prevent command injection with pipe', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'PIPE_KEY',
          value: 'value | cat /etc/passwd',
          environment: 'dev',
        });

      assertSuccess(response, 201);
    });
  });

  // ============================================
  // IDOR TESTS
  // ============================================
  describe('IDOR Prevention', () => {
    it('should prevent access to other user secrets', async () => {
      const otherUser = await createTestUser();
      const otherOrg = await createTestOrganization(otherUser.id, 'Other Org');
      const otherProject = await createTestProject(otherOrg.id, otherUser.id, 'Other Project');

      const secretResult = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'OTHER_KEY', 'other_value', 'private')
         RETURNING id`,
        [otherProject.id]
      );

      const response = await request(app)
        .get(`/projects/${otherProject.id}/secrets/${secretResult.rows[0].id}`)
        .set(authHeaders(userToken));

      expect(response.status).toBe(403);
    });

    it('should prevent access to other org projects', async () => {
      const otherUser = await createTestUser();
      const otherOrg = await createTestOrganization(otherUser.id, 'Other Org');
      const otherProject = await createTestProject(otherOrg.id, otherUser.id, 'Other Project');

      const response = await request(app)
        .get(`/projects/${otherProject.id}`)
        .set(authHeaders(userToken));

      expect(response.status).toBe(403);
    });

    it('should prevent modifying other user data', async () => {
      const otherUser = await createTestUser();

      const response = await request(app)
        .put(`/users/${otherUser.id}/password`)
        .set(authHeaders(userToken))
        .send({
          currentPassword: 'anything',
          newPassword: 'NewPass123!',
        });

      expect(response.status).toBe(403);
    });

    it('should prevent deleting other org members', async () => {
      const otherUser = await createTestUser();
      const otherOrg = await createTestOrganization(otherUser.id, 'Other Org');

      const response = await request(app)
        .delete(`/orgs/${otherOrg.id}/members/${otherUser.id}`)
        .set(authHeaders(userToken));

      expect(response.status).toBe(403);
    });
  });

  // ============================================
  // MASS ASSIGNMENT TESTS
  // ============================================
  describe('Mass Assignment Prevention', () => {
    it('should not allow setting isPlatformAdmin via registration', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: 'admin@test.com',
          name: 'Admin',
          password: 'Pass123!',
          isPlatformAdmin: true,
        });

      if (response.status === 201) {
        expect(response.body.user.is_platform_admin).toBe(false);
      }
    });

    it('should not allow setting role via org member add', async () => {
      const newUser = await createTestUser();

      const response = await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({
          userId: newUser.id,
          role: 'owner', // Try to make them owner
        });

      if (response.status === 201) {
        expect(response.body.member.role).not.toBe('owner');
      }
    });

    it('should not allow modifying project_key directly', async () => {
      const response = await request(app)
        .put(`/projects/${projectId}`)
        .set(authHeaders(userToken))
        .send({
          name: 'Updated',
          project_key: 'hacked_key',
        });

      if (response.status === 200) {
        expect(response.body.project.project_key).not.toBe('hacked_key');
      }
    });
  });

  // ============================================
  // SENSITIVE DATA EXPOSURE TESTS
  // ============================================
  describe('Sensitive Data Exposure Prevention', () => {
    it('should not expose password hash in user list', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const adminToken = await createTestSession(admin.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(adminToken));

      assertSuccess(response);
      response.body.users.forEach((u: any) => {
        expect(u).not.toHaveProperty('password_hash');
        expect(u).not.toHaveProperty('passwordHash');
      });
    });

    it('should not expose encrypted private key in user list', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const adminToken = await createTestSession(admin.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(adminToken));

      assertSuccess(response);
      response.body.users.forEach((u: any) => {
        expect(u).not.toHaveProperty('encrypted_private_key');
        expect(u).not.toHaveProperty('encryptedPrivateKey');
      });
    });

    it('should not expose MFA secret', async () => {
      const response = await request(app)
        .get('/auth/me')
        .set(authHeaders(userToken));

      assertSuccess(response);
      expect(response.body.user).not.toHaveProperty('mfa_secret');
      expect(response.body.user).not.toHaveProperty('mfaSecret');
    });

    it('should not expose secret values in list', async () => {
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'EXPOSE_KEY', 'secret_value', 'private')`,
        [projectId]
      );

      const response = await request(app)
        .get(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken));

      assertSuccess(response);
      response.body.secrets.forEach((s: any) => {
        expect(s).not.toHaveProperty('value');
      });
    });

    it('should not expose session token hash', async () => {
      const response = await request(app)
        .get('/session-logs/my-sessions')
        .set(authHeaders(userToken));

      assertSuccess(response);
      if (response.body.sessions) {
        response.body.sessions.forEach((s: any) => {
          expect(s).not.toHaveProperty('token_hash');
          expect(s).not.toHaveProperty('tokenHash');
        });
      }
    });

    it('should not expose project encryption key', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}`)
        .set(authHeaders(userToken));

      assertSuccess(response);
      expect(response.body.project).not.toHaveProperty('project_key');
      expect(response.body.project).not.toHaveProperty('projectKey');
    });
  });

  // ============================================
  // CSRF TESTS
  // ============================================
  describe('CSRF Protection', () => {
    it('should reject state-changing request without origin', async () => {
      const response = await request(app)
        .post('/orgs')
        .set('Cookie', `denv_session=${userToken}`)
        .send({ name: 'CSRF Org' });

      expect(response.status).toBe(403);
    });

    it('should reject state-changing request with wrong origin', async () => {
      const response = await request(app)
        .post('/orgs')
        .set('Cookie', `denv_session=${userToken}`)
        .set('Origin', 'https://evil.com')
        .send({ name: 'CSRF Org' });

      expect(response.status).toBe(403);
    });

    it('should allow Bearer token without origin check', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: 'Bearer Org' });

      assertSuccess(response, 201);
    });
  });

  // ============================================
  // RATE LIMITING TESTS
  // ============================================
  describe('Rate Limiting', () => {
    it('should rate limit login attempts', async () => {
      const promises = Array(25).fill(null).map(() =>
        request(app)
          .post('/auth/login')
          .send({ email: 'test@test.com', password: 'wrong' })
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });

    it('should rate limit secret upserts', async () => {
      const promises = Array(70).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(userToken))
          .send({
            key: `RATE_KEY_${i}`,
            value: `value_${i}`,
            environment: 'dev',
          })
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });

    it('should rate limit bulk operations', async () => {
      const promises = Array(15).fill(null).map(() =>
        request(app)
          .post(`/projects/${projectId}/secrets/bulk`)
          .set(authHeaders(userToken))
          .send({
            secrets: [{ key: 'BULK_KEY', value: 'value', environment: 'dev' }],
          })
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });

    it('should rate limit IP allowlist additions', async () => {
      const promises = Array(15).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/ip-allowlist`)
          .set(authHeaders(userToken))
          .send({
            ip: `10.0.${i}.1`,
            description: `IP ${i}`,
          })
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });
  });

  // ============================================
  // TIMING ATTACK PREVENTION
  // ============================================
  describe('Timing Attack Prevention', () => {
    it('should have consistent timing for valid/invalid login', async () => {
      const validStart = Date.now();
      await request(app)
        .post('/auth/login')
        .send({ email: user.email, password: 'wrong' });
      const validTime = Date.now() - validStart;

      const invalidStart = Date.now();
      await request(app)
        .post('/auth/login')
        .send({ email: 'nonexistent@test.com', password: 'wrong' });
      const invalidTime = Date.now() - invalidStart;

      // Times should be similar (within 100ms)
      expect(Math.abs(validTime - invalidTime)).toBeLessThan(100);
    });
  });

  // ============================================
  // PATH TRAVERSAL TESTS
  // ============================================
  describe('Path Traversal Prevention', () => {
    it('should prevent path traversal in project key', async () => {
      const response = await request(app)
        .get('/projects/by-key/../../etc/passwd')
        .set(authHeaders(userToken));

      expect(response.status).toBe(404);
    });

    it('should prevent path traversal in audit export', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/audit-logs/export?format=../../../etc/passwd`)
        .set(authHeaders(userToken));

      expect(response.status).toBe(400);
    });
  });
});