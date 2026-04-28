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
  authHeaders,
  assertUnauthorized,
  assertForbidden,
  assertSuccess,
  assertNotFound,
} from './setup';
import { query } from '../../db/db';

describe('Session Logs E2E Tests', () => {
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

    admin = await createTestUser({ isPlatformAdmin: true });
    orgOwner = await createTestUser();
    regularUser = await createTestUser();

    const org = await createTestOrganization(orgOwner.id, 'Session Test Org');
    orgId = org.id;

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, regularUser.id, 'member']
    );

    adminToken = await createTestSession(admin.id);
    ownerToken = await createTestSession(orgOwner.id);
    userToken = await createTestSession(regularUser.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // LIST SESSION LOGS (Admin)
  // ============================================
  describe('GET /session-logs', () => {
    beforeEach(async () => {
      // Create some session logs
      await query(
        `INSERT INTO session_logs (user_id, action, ip_address, user_agent, metadata)
         VALUES ($1, 'login', '127.0.0.1', 'test-agent', $2)`,
        [orgOwner.id, JSON.stringify({ method: 'password' })]
      );
      await query(
        `INSERT INTO session_logs (user_id, action, ip_address, user_agent, metadata)
         VALUES ($1, 'secret_access', '127.0.0.1', 'test-agent', $2)`,
        [orgOwner.id, JSON.stringify({ projectId: 'test' })]
      );
    });

    it('should list session logs as org admin', async () => {
      const response = await request(app)
        .get('/session-logs')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.sessions.length).toBeGreaterThan(0);
    });

    it('should list session logs as platform admin', async () => {
      const response = await request(app)
        .get('/session-logs')
        .set(authHeaders(adminToken));

      assertSuccess(response);
    });

    it('should reject as regular member', async () => {
      const response = await request(app)
        .get('/session-logs')
        .set(authHeaders(userToken));

      assertForbidden(response);
    });

    it('should reject unauthenticated', async () => {
      const response = await request(app).get('/session-logs');
      assertUnauthorized(response);
    });

    it('should filter by user', async () => {
      const response = await request(app)
        .get(`/session-logs?userId=${orgOwner.id}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });

    it('should filter by action', async () => {
      const response = await request(app)
        .get('/session-logs?action=login')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });

    it('should support pagination', async () => {
      const response = await request(app)
        .get('/session-logs?limit=10&offset=0')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.sessions.length).toBeLessThanOrEqual(10);
    });
  });

  // ============================================
  // GET SESSION STATS
  // ============================================
  describe('GET /session-logs/stats', () => {
    it('should get session stats as org admin', async () => {
      const response = await request(app)
        .get('/session-logs/stats')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body).toHaveProperty('total');
      expect(response.body).toHaveProperty('active');
    });

    it('should reject as regular member', async () => {
      const response = await request(app)
        .get('/session-logs/stats')
        .set(authHeaders(userToken));

      assertForbidden(response);
    });
  });

  // ============================================
  // LIST ACTIVE SESSIONS
  // ============================================
  describe('GET /session-logs/active', () => {
    it('should list active sessions as org admin', async () => {
      const response = await request(app)
        .get('/session-logs/active')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });

    it('should reject as regular member', async () => {
      const response = await request(app)
        .get('/session-logs/active')
        .set(authHeaders(userToken));

      assertForbidden(response);
    });
  });

  // ============================================
  // TERMINATE SESSION
  // ============================================
  describe('POST /session-logs/:sessionId/terminate', () => {
    let sessionId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO user_sessions (user_id, token_hash, expires_at, ip_address, user_agent)
         VALUES ($1, $2, $3, '127.0.0.1', 'test-agent')
         RETURNING id`,
        [regularUser.id, 'test_hash', new Date(Date.now() + 24 * 60 * 60 * 1000)]
      );
      sessionId = result.rows[0].id;
    });

    it('should terminate session as org admin', async () => {
      const response = await request(app)
        .post(`/session-logs/${sessionId}/terminate`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);

      // Verify terminated
      const verify = await query('SELECT * FROM user_sessions WHERE id = $1', [sessionId]);
      expect(verify.rows.length).toBe(0);
    });

    it('should reject terminate for non-existent session', async () => {
      const response = await request(app)
        .post('/session-logs/00000000-0000-0000-0000-000000000000/terminate')
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });

    it('should reject as regular member', async () => {
      const response = await request(app)
        .post(`/session-logs/${sessionId}/terminate`)
        .set(authHeaders(userToken));

      assertForbidden(response);
    });
  });

  // ============================================
  // MY SESSIONS
  // ============================================
  describe('GET /session-logs/my-sessions', () => {
    it('should list own sessions', async () => {
      const response = await request(app)
        .get('/session-logs/my-sessions')
        .set(authHeaders(userToken));

      assertSuccess(response);
      expect(response.body.sessions).toBeDefined();
    });

    it('should reject unauthenticated', async () => {
      const response = await request(app).get('/session-logs/my-sessions');
      assertUnauthorized(response);
    });
  });

  // ============================================
  // MANUAL CLEANUP (Platform Admin)
  // ============================================
  describe('POST /session-logs/cleanup/run', () => {
    it('should run cleanup as platform admin', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run')
        .set(authHeaders(adminToken));

      assertSuccess(response);
    });

    it('should reject as org admin', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run')
        .set(authHeaders(ownerToken));

      assertForbidden(response);
    });

    it('should reject as regular user', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run')
        .set(authHeaders(userToken));

      assertForbidden(response);
    });
  });
});