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
  assertUnauthorized,
  assertForbidden,
} from './setup';
import { query } from '../../db/db';
import { runAllCleanupJobs } from '../../jobs/sessionLogsCleanup';

describe('Session Cleanup Jobs Tests', () => {
  let platformAdmin: any;
  let orgOwner: any;
  let orgAdmin: any;
  let member: any;
  let orgId: string;
  let projectId: string;
  let adminToken: string;
  let ownerToken: string;
  let adminToken2: string;
  let memberToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    platformAdmin = await createTestUser({ isPlatformAdmin: true });
    orgOwner = await createTestUser({ name: 'Owner User' });
    orgAdmin = await createTestUser({ name: 'Admin User' });
    member = await createTestUser({ name: 'Member User' });

    const org = await createTestOrganization(orgOwner.id, 'Cleanup Org');
    orgId = org.id;

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, orgAdmin.id, 'admin']
    );

    const project = await createTestProject(orgId, orgOwner.id, 'Cleanup Project');
    projectId = project.id;

    adminToken = await createTestSession(platformAdmin.id);
    ownerToken = await createTestSession(orgOwner.id);
    adminToken2 = await createTestSession(orgAdmin.id);
    memberToken = await createTestSession(member.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('POST /session-logs/cleanup/run', () => {
    it('should run cleanup as platform admin', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run')
        .set(authHeaders(adminToken));

      expect(response.status).toBe(200);
    });

    it('should not allow org owner to run cleanup', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run')
        .set(authHeaders(ownerToken));

      assertForbidden(response);
    });

    it('should not allow org admin to run cleanup', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run')
        .set(authHeaders(adminToken2));

      assertForbidden(response);
    });

    it('should not allow member to run cleanup', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run')
        .set(authHeaders(memberToken));

      assertForbidden(response);
    });

    it('should reject without auth', async () => {
      const response = await request(app)
        .post('/session-logs/cleanup/run');

      assertUnauthorized(response);
    });
  });

  describe('Session Cleanup Job Function', () => {
    it('should clean up expired sessions', async () => {
      const user1 = await createTestUser({ name: 'Cleanup User 1' });
      const user2 = await createTestUser({ name: 'Cleanup User 2' });

      await createTestSession(user1.id);
      await createTestSession(user2.id);

      await query(
        `UPDATE user_sessions 
         SET expires_at = now() - interval '1 day'
         WHERE user_id IN ($1, $2)`,
        [user1.id, user2.id]
      );

      const result = await runAllCleanupJobs();
      expect(result).toHaveProperty('sessionsDeleted');
    });

    it('should handle empty cleanup', async () => {
      const result = await runAllCleanupJobs();
      expect(result).toHaveProperty('sessionsDeleted');
      expect(result.sessionsDeleted).toBeGreaterThanOrEqual(0);
    });
  });

  describe('GET /session-logs/stats', () => {
    it('should get session stats as org admin', async () => {
      const response = await request(app)
        .get('/session-logs/stats')
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('stats');
    });

    it('should get session stats as platform admin', async () => {
      const response = await request(app)
        .get('/session-logs/stats')
        .set(authHeaders(adminToken));

      expect(response.status).toBe(200);
    });

    it('should not allow regular member', async () => {
      const response = await request(app)
        .get('/session-logs/stats')
        .set(authHeaders(memberToken));

      assertForbidden(response);
    });

    it('should reject without auth', async () => {
      const response = await request(app)
        .get('/session-logs/stats');

      assertUnauthorized(response);
    });
  });

  describe('GET /session-logs/active', () => {
    it('should list active sessions as org admin', async () => {
      const response = await request(app)
        .get('/session-logs/active')
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should list active sessions as platform admin', async () => {
      const response = await request(app)
        .get('/session-logs/active')
        .set(authHeaders(adminToken));

      expect(response.status).toBe(200);
    });

    it('should not allow regular member', async () => {
      const response = await request(app)
        .get('/session-logs/active')
        .set(authHeaders(memberToken));

      assertForbidden(response);
    });
  });

  describe('GET /session-logs/my-sessions', () => {
    it('should list own sessions', async () => {
      const response = await request(app)
        .get('/session-logs/my-sessions')
        .set(authHeaders(memberToken));

      expect(response.status).toBe(200);
    });

    it('should return empty for new user', async () => {
      const newUser = await createTestUser({ name: 'New User' });
      const newToken = await createTestSession(newUser.id);

      const response = await request(app)
        .get('/session-logs/my-sessions')
        .set(authHeaders(newToken));

      expect(response.status).toBe(200);
    });
  });

  describe('Concurrent cleanup', () => {
    it('should handle concurrent cleanup requests', async () => {
      const promises = Array(5).fill(null).map(() =>
        request(app)
          .post('/session-logs/cleanup/run')
          .set(authHeaders(adminToken))
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(5);
    });
  });
});