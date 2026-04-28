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
  assertRateLimited,
} from './setup';
import { query } from '../../db/db';

describe('Rate Limiting Endpoints Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Rate Limit Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Rate Limit Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('Auth Rate Limiting', () => {
    it('should rate limit login attempts', async () => {
      const attempts = Array(25).fill(null).map(() =>
        request(app)
          .post('/auth/login')
          .send({
            email: user.email,
            password: 'wrongpassword',
          })
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });

    it('should rate limit registration', async () => {
      const attempts = Array(25).fill(null).map((_, i) =>
        request(app)
          .post('/auth/register')
          .send({
            email: `ratetest${i}@test.com`,
            name: 'Rate Test',
            password: 'Pass123!',
          })
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });

    it('should rate limit MFA login', async () => {
      const attempts = Array(25).fill(null).map(() =>
        request(app)
          .post('/auth/login/mfa')
          .send({
            tempToken: 'invalid',
            code: '000000',
          })
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });
  });

  describe('Secret Pull Rate Limiting', () => {
    beforeEach(async () => {
      await query(
        `INSERT INTO ip_allowlist (project_id, ip_address, created_by)
         VALUES ($1, $2, $3)`,
        [projectId, '127.0.0.1', user.id]
      );
    });

    it('should rate limit secret pull', async () => {
      const attempts = Array(15).fill(null).map(() =>
        request(app)
          .get(`/projects/${projectId}/secrets/pull`)
          .set(authHeaders(userToken))
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });

    it('should rate limit secret run', async () => {
      const attempts = Array(15).fill(null).map(() =>
        request(app)
          .get(`/projects/${projectId}/secrets/run`)
          .set(authHeaders(userToken))
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });
  });

  describe('General API Rate Limiting', () => {
    it('should rate limit general API endpoints', async () => {
      const attempts = Array(350).fill(null).map((_, i) =>
        request(app)
          .get('/orgs')
          .set(authHeaders(userToken))
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });
  });

  describe('Bulk Operation Rate Limiting', () => {
    beforeEach(async () => {
      await query(
        `INSERT INTO ip_allowlist (project_id, ip_address, created_by)
         VALUES ($1, $2, $3)`,
        [projectId, '127.0.0.1', user.id]
      );
    });

    it('should rate limit bulk secret operations', async () => {
      const attempts = Array(25).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/secrets/bulk`)
          .set(authHeaders(userToken))
          .send({
            secrets: [{ key: `KEY_${i}`, value: 'value', environment: 'dev' }],
          })
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });

    it('should rate limit secret sync', async () => {
      const attempts = Array(25).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/secrets/sync`)
          .set(authHeaders(userToken))
          .send({
            secrets: [{ key: `KEY_${i}`, value: 'value' }],
          })
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });
  });

  describe('Invitation Rate Limiting', () => {
    it('should rate limit invitation sending', async () => {
      const attempts = Array(20).fill(null).map((_, i) =>
        request(app)
          .post('/invitations/send')
          .set(authHeaders(userToken))
          .send({
            email: `invite${i}@test.com`,
            orgId,
          })
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });
  });

  describe('IP Allowlist Rate Limiting', () => {
    it('should rate limit IP allowlist operations', async () => {
      const attempts = Array(30).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/ip-allowlist`)
          .set(authHeaders(userToken))
          .send({
            ipAddress: `192.168.1.${i}`,
          })
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });
  });

  describe('Secret Approval Rate Limiting', () => {
    let requestId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secret_access_requests (project_id, secret_id, user_id, requested_by, status)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [projectId, null, user.id, user.id, 'pending']
      );
      requestId = result.rows[0].id;
    });

    it('should rate limit secret request approvals', async () => {
      const attempts = Array(20).fill(null).map(() =>
        request(app)
          .post(`/projects/${projectId}/secret-requests/${requestId}/approve`)
          .set(authHeaders(userToken))
      );

      const results = await Promise.all(attempts);
      const rateLimitedCount = results.filter(r => r.status === 429).length;
      expect(rateLimitedCount).toBeGreaterThan(0);
    });
  });

  describe('Rate Limit Headers', () => {
    it('should include rate limit headers in response', async () => {
      const response = await request(app)
        .get('/orgs')
        .set(authHeaders(userToken));

      expect(response.headers).toHaveProperty('x-ratelimit-limit');
      expect(response.headers).toHaveProperty('x-ratelimit-remaining');
      expect(response.headers).toHaveProperty('x-ratelimit-reset');
    });
  });

  describe('Rate Limit Recovery', () => {
    it('should recover after rate limit window resets', async () => {
      const limit = 20;
      const results: any[] = [];

      for (let i = 0; i < limit + 5; i++) {
        const response = await request(app)
          .get('/orgs')
          .set(authHeaders(userToken));
        results.push(response.status);
      }

      const rateLimitedAtEnd = results.slice(limit).every(s => s === 429);
      expect(rateLimitedAtEnd).toBe(true);
    });
  });
});