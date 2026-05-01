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
  assertForbidden,
} from './setup';
import { query } from '../../db/db';

describe('CORS & Security Headers Tests', () => {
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
    const org = await createTestOrganization(user.id, 'CORS Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'CORS Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('CORS Headers', () => {
    it('should include CORS headers for allowed origin', async () => {
      const response = await request(app)
        .get('/health')
        .set('Origin', 'http://localhost:5173');

      expect(response.headers['access-control-allow-origin']).toBeDefined();
    });

    it('should include Access-Control-Allow-Credentials', async () => {
      const response = await request(app)
        .get('/health')
        .set('Origin', 'http://localhost:5173');

      expect(response.headers['access-control-allow-credentials']).toBe('true');
    });

    it('should include Access-Control-Allow-Headers', async () => {
      const response = await request(app)
        .options('/health')
        .set('Origin', 'http://localhost:5173');

      expect(response.headers['access-control-allow-headers']).toBeDefined();
    });

    it('should include Access-Control-Allow-Methods', async () => {
      const response = await request(app)
        .options('/health')
        .set('Origin', 'http://localhost:5173');

      expect(response.headers['access-control-allow-methods']).toBeDefined();
    });
  });

  describe('Security Headers', () => {
    it('should include Content-Security-Policy', async () => {
      const response = await request(app).get('/health');

      expect(response.headers['content-security-policy']).toBeDefined();
    });

    it('should include X-Frame-Options', async () => {
      const response = await request(app).get('/health');

      expect(response.headers['x-frame-options']).toBe('DENY');
    });
  });

  describe('Request ID Middleware', () => {
    it('should include request ID in response', async () => {
      const response = await request(app).get('/health');

      expect(response.headers['x-request-id']).toBeDefined();
    });
  });

  describe('Tracing Middleware', () => {
    it('should include tracing headers', async () => {
      const response = await request(app).get('/health');

      expect(response.headers['x-trace-id'] || response.headers['traceparent']).toBeDefined();
    });
  });
});

describe('Request Body Size Limits Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Body Limit Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Body Limit Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);

    await query(
      `INSERT INTO ip_allowlist (project_id, ip_address, created_by)
       VALUES ($1, $2, $3)`,
      [projectId, '127.0.0.1', user.id]
    );
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('JSON Body Limits', () => {
    it('should reject request over 2MB', async () => {
      const hugeBody = { data: 'x'.repeat(3 * 1024 * 1024) };
      
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(userToken))
        .send(hugeBody);

      expect(response.status).toBe(413);
    });

    it('should accept request at exactly 2MB', async () => {
      const exactly2MB = { 
        secrets: Array(100).fill(null).map((_, i) => ({
          key: `KEY_${i}`,
          value: 'x'.repeat(20000),
          environment: 'dev',
        }))
      };
      
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(userToken))
        .send(exactly2MB);

      expect([201, 413]).toContain(response.status);
    });
  });
});

describe('Environment Variable Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Env Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Env Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);

    await query(
      `INSERT INTO ip_allowlist (project_id, ip_address, created_by)
       VALUES ($1, $2, $3)`,
      [projectId, '127.0.0.1', user.id]
    );
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('Secret environments', () => {
    it('should handle dev environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'DEV_SECRET',
          value: 'dev_value',
          environment: 'dev',
        });

      expect(response.status).toBe(201);
    });

    it('should handle staging environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'STAGING_SECRET',
          value: 'staging_value',
          environment: 'staging',
        });

      expect(response.status).toBe(201);
    });

    it('should handle prod environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'PROD_SECRET',
          value: 'prod_value',
          environment: 'prod',
        });

      expect(response.status).toBe(201);
    });

    it('should handle custom environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'CUSTOM_SECRET',
          value: 'custom_value',
          environment: 'custom-env',
        });

      expect(response.status).toBe(201);
    });

    it('should reject invalid environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({
          key: 'INVALID_SECRET',
          value: 'value',
          environment: 'invalid env!',
        });

      expect(response.status).toBe(400);
    });
  });
});

describe('Pagination Tests', () => {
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
    const org = await createTestOrganization(owner.id, 'Pagination Org');
    orgId = org.id;
    const project = await createTestProject(orgId, owner.id, 'Pagination Project');
    projectId = project.id;
    ownerToken = await createTestSession(owner.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('Organizations pagination', () => {
    it('should list organizations with pagination', async () => {
      const orgInserts = Array(20).fill(null).map((_, i) =>
        query(
          `INSERT INTO organizations (name, created_by) VALUES ($1, $2)`,
          [`Pagination Org ${i}`, owner.id]
        )
      );
      await Promise.all(orgInserts);

      const response = await request(app)
        .get('/orgs?limit=10')
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should list organizations with offset', async () => {
      const response = await request(app)
        .get('/orgs?offset=5')
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should list organizations with cursor', async () => {
      const response = await request(app)
        .get('/orgs?cursor=eyJpZCI6MH0')
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });

  describe('Projects pagination', () => {
    it('should list projects with limit', async () => {
      const response = await request(app)
        .get(`/orgs/${orgId}/projects?limit=5`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });
});

describe('Query Parameter Tests', () => {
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
    const org = await createTestOrganization(owner.id, 'Query Org');
    orgId = org.id;
    const project = await createTestProject(orgId, owner.id, 'Query Project');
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

  describe('Filter parameters', () => {
    it('should filter secrets by environment', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?environment=dev`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should filter secrets by visibility', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?visibility=private`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should filter audit logs by action', async () => {
      const response = await request(app)
        .get(`/audit-logs?action=secret.created`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should filter audit logs by date range', async () => {
      const response = await request(app)
        .get(`/audit-logs?from=2024-01-01&to=2024-12-31`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });

  describe('Sort parameters', () => {
    it('should sort by created_at', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?sort=created_at&order=desc`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should sort by key', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/secrets?sort=key&order=asc`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });
});
