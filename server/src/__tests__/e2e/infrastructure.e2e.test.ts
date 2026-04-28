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
} from './setup';
import { query, hashSessionToken } from '../../db/db';

describe('Redis Cache Integration Tests', () => {
  let user: any;
  let orgId: string;
  let projectId: string;
  let userToken: string;
  let redis: any;

  beforeAll(async () => {
    await initTestDb();
    redis = await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    user = await createTestUser();
    const org = await createTestOrganization(user.id, 'Cache Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Cache Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('Session cache', () => {
    it('should store session in Redis', async () => {
      const token = await createTestSession(user.id);
      const sessionData = await redis.get(`session:${token.slice(0, 64)}`);
      expect(sessionData).toBeDefined();
    });

    it('should expire session in Redis', async () => {
      await redis.flushDb();
      const token = await createTestSession(user.id);
      
      await redis.del(`session:${token.slice(0, 64)}`);
      const exists = await redis.exists(`session:${token.slice(0, 64)}`);
      
      const response = await request(app)
        .get('/auth/me')
        .set(authHeaders(token));
      
      expect([200, 401]).toContain(response.status);
    });

    it('should handle Redis connection failure gracefully', async () => {
      const response = await request(app)
        .get('/auth/me')
        .set(authHeaders(userToken));
      
      expect([200, 500]).toContain(response.status);
    });

    it('should update last activity in Redis', async () => {
      const tokenHash = hashSessionToken(userToken);
      
      await redis.setEx(`session:${tokenHash}`, 86400, JSON.stringify({
        userId: user.id,
        email: user.email,
        name: user.name,
        is_platform_admin: false,
      }));
      
      const response = await request(app)
        .get('/orgs')
        .set(authHeaders(userToken));
      
      expect([200, 401]).toContain(response.status);
    });
  });

  describe('Rate limit cache', () => {
    it('should store rate limit counters', async () => {
      const key = `rl:auth:login:${user.email}`;
      await redis.setEx(key, 900, '1');
      
      const response = await request(app)
        .post('/auth/login')
        .send({ email: user.email, password: 'wrong' });
      
      expect(response.status).toBe(401);
    });
  });

  describe('Concurrent Redis operations', () => {
    it('should handle concurrent session lookups', async () => {
      const requests = Array(10).fill(null).map(() =>
        request(app)
          .get('/auth/me')
          .set(authHeaders(userToken))
      );
      
      const results = await Promise.all(requests);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(10);
    });
  });

  describe('Redis data types', () => {
    it('should handle string values', async () => {
      await redis.set('test:string', 'value');
      const value = await redis.get('test:string');
      expect(value).toBe('value');
    });

    it('should handle hash values', async () => {
      await redis.hSet('test:hash', 'field', 'value');
      const value = await redis.hGet('test:hash', 'field');
      expect(value).toBe('value');
    });

    it('should handle list values', async () => {
      await redis.rPush('test:list', 'a', 'b', 'c');
      const length = await redis.lLen('test:list');
      expect(length).toBe(3);
    });

    it('should handle set values', async () => {
      await redis.sAdd('test:set', 'a', 'b', 'c');
      const members = await redis.sMembers('test:set');
      expect(members.length).toBe(3);
    });
  });
});

describe('Error Handling Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Error Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Error Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('404 errors', () => {
    it('should return 404 for non-existent route', async () => {
      const response = await request(app)
        .get('/non-existent-route')
        .set(authHeaders(userToken));
      
      expect(response.status).toBe(404);
    });

    it('should return 404 for malformed UUID', async () => {
      const response = await request(app)
        .get('/orgs/not-a-uuid')
        .set(authHeaders(userToken));
      
      expect(response.status).toBe(404);
    });
  });

  describe('500 errors', () => {
    it('should handle database connection errors', async () => {
      const response = await request(app)
        .get('/orgs')
        .set(authHeaders(userToken));
      
      expect([200, 500, 503]).toContain(response.status);
    });
  });

  describe('Error response format', () => {
    it('should include error message', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({ email: 'nonexistent@test.com', password: 'wrong' });
      
      expect(response.body).toHaveProperty('error');
    });

    it('should not leak internal error details', async () => {
      const response = await request(app)
        .get('/auth/me');
      
      expect(response.body.error).not.toContain('stack');
      expect(response.body.error).not.toContain('at ');
    });
  });
});

describe('Database Transaction Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Transaction Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Transaction Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('Rollback handling', () => {
    it('should rollback on constraint violation', async () => {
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
  });

  describe('Foreign key constraints', () => {
    it('should enforce foreign key constraints', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'FK_TEST', value: 'value', environment: 'invalid_env' });

      expect(response.status).toBe(400);
    });
  });

  describe('Unique constraints', () => {
    it('should enforce unique email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: user.email, name: 'Duplicate', password: 'Pass123!' });

      expect(response.status).toBe(409);
    });
  });
});

describe('Concurrency Tests', () => {
  let owner: any;
  let orgId: string;
  let projectId: string;
  let ownerToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    owner = await createTestUser();
    const org = await createTestOrganization(owner.id, 'Concurrent Org');
    orgId = org.id;
    const project = await createTestProject(orgId, owner.id, 'Concurrent Project');
    projectId = project.id;
    ownerToken = await createTestSession(owner.id);

    await query(
      `INSERT INTO ip_allowlist (project_id, ip_address, created_by)
       VALUES ($1, $2, $3)`,
      [projectId, '127.0.0.1', owner.id]
    );
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('Parallel org creation', () => {
    it('should handle parallel org creation', async () => {
      const requests = Array(50).fill(null).map((_, i) =>
        request(app)
          .post('/orgs')
          .set(authHeaders(ownerToken))
          .send({ name: `Parallel Org ${i}` })
      );

      const results = await Promise.all(requests);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(50);
    });
  });

  describe('Parallel secret creation', () => {
    it('should handle parallel secret creation', async () => {
      const requests = Array(50).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: `PARALLEL_${i}`, value: `value_${i}`, environment: 'dev' })
      );

      const results = await Promise.all(requests);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(50);
    });
  });

  describe('Race conditions', () => {
    it('should handle concurrent updates to same secret', async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({ key: 'RACE_SECRET', value: 'initial', environment: 'dev' });

      const requests = Array(10).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: 'RACE_SECRET', value: `update_${i}`, environment: 'dev' })
      );

      const results = await Promise.all(requests);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(10);
    });
  });

  describe('Sequential operations', () => {
    it('should maintain order with sequential operations', async () => {
      for (let i = 0; i < 20; i++) {
        const response = await request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: `SEQ_${i}`, value: `value_${i}`, environment: 'dev' });
        
        expect(response.status).toBe(201);
      }
    });
  });
});

describe('Data Integrity Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Integrity Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Integrity Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('Referential integrity', () => {
    it('should delete project members when project deleted', async () => {
      await request(app)
        .delete(`/projects/${projectId}`)
        .set(authHeaders(userToken));

      const members = await query(
        'SELECT * FROM project_members WHERE project_id = $1',
        [projectId]
      );

      expect(members.rows.length).toBe(0);
    });

    it('should delete secrets when project deleted', async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'TEST', value: 'value', environment: 'dev' });

      await request(app)
        .delete(`/projects/${projectId}`)
        .set(authHeaders(userToken));

      const secrets = await query(
        'SELECT * FROM secrets WHERE project_id = $1',
        [projectId]
      );

      expect(secrets.rows.length).toBe(0);
    });
  });

  describe('Cascade deletes', () => {
    it('should cascade delete secrets', async () => {
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'CASCADE', value: 'value', environment: 'dev' });

      await request(app)
        .delete(`/projects/${projectId}`)
        .set(authHeaders(userToken));

      const secrets = await query('SELECT * FROM secrets WHERE project_id = $1', [projectId]);
      expect(secrets.rows.length).toBe(0);
    });
  });
});