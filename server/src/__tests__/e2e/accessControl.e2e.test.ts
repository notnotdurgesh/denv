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
  randomString,
} from './setup';
import { query } from '../../db/db';

describe('Access Control E2E Tests', () => {
  let admin: any;
  let orgOwner: any;
  let orgAdmin: any;
  let regularUser: any;
  let orgId: string;
  let projectId: string;
  let adminToken: string;
  let ownerToken: string;
  let admin2Token: string;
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
    orgAdmin = await createTestUser();
    regularUser = await createTestUser();

    const org = await createTestOrganization(orgOwner.id, 'Access Control Org');
    orgId = org.id;

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, orgAdmin.id, 'admin']
    );
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, regularUser.id, 'member']
    );

    const project = await createTestProject(orgId, orgOwner.id, 'Access Control Project');
    projectId = project.id;

    adminToken = await createTestSession(admin.id);
    ownerToken = await createTestSession(orgOwner.id);
    admin2Token = await createTestSession(orgAdmin.id);
    userToken = await createTestSession(regularUser.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // ACCESS PRESETS
  // ============================================
  describe('Access Presets', () => {
    describe('GET /access-presets', () => {
      it('should list presets as org admin', async () => {
        const response = await request(app)
          .get('/access-presets')
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.presets).toBeDefined();
      });

      it('should reject as regular member', async () => {
        const response = await request(app)
          .get('/access-presets')
          .set(authHeaders(userToken));

        assertForbidden(response);
      });
    });

    describe('POST /access-presets', () => {
      it('should create preset as org owner', async () => {
        const response = await request(app)
          .post('/access-presets')
          .set(authHeaders(ownerToken))
          .send({
            name: 'Dev Team',
            environments: ['dev', 'staging'],
          });

        assertSuccess(response, 201);
        expect(response.body.preset.name).toBe('Dev Team');
      });

      it('should create preset as org admin', async () => {
        const response = await request(app)
          .post('/access-presets')
          .set(authHeaders(admin2Token))
          .send({
            name: 'Admin Team',
            environments: ['dev'],
          });

        assertSuccess(response, 201);
      });

      it('should reject preset without name', async () => {
        const response = await request(app)
          .post('/access-presets')
          .set(authHeaders(ownerToken))
          .send({
            environments: ['dev'],
          });

        assertValidationError(response);
      });

      it('should reject preset as regular member', async () => {
        const response = await request(app)
          .post('/access-presets')
          .set(authHeaders(userToken))
          .send({
            name: 'Member Team',
            environments: ['dev'],
          });

        assertForbidden(response);
      });
    });

    describe('DELETE /access-presets/:id', () => {
      let presetId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO access_presets (name, environments, org_id)
           VALUES ($1, $2, $3)
           RETURNING id`,
          ['Test Preset', ['dev'], orgId]
        );
        presetId = result.rows[0].id;
      });

      it('should delete preset as org owner', async () => {
        const response = await request(app)
          .delete(`/access-presets/${presetId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should reject delete as regular member', async () => {
        const response = await request(app)
          .delete(`/access-presets/${presetId}`)
          .set(authHeaders(userToken));

        assertForbidden(response);
      });
    });
  });

  // ============================================
  // IP ALLOWLIST
  // ============================================
  describe('IP Allowlist', () => {
    describe('GET /projects/:projectId/ip-allowlist', () => {
      it('should list IP allowlist', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/ip-allowlist`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.allowlist).toBeDefined();
      });

      it('should reject unauthenticated', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/ip-allowlist`);

        assertUnauthorized(response);
      });
    });

    describe('POST /projects/:projectId/ip-allowlist', () => {
      it('should add IP to allowlist', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/ip-allowlist`)
          .set(authHeaders(ownerToken))
          .send({
            ip: '192.168.1.1',
            description: 'Office IP',
          });

        assertSuccess(response, 201);
        expect(response.body.entry.ip).toBe('192.168.1.1');
      });

      it('should add CIDR to allowlist', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/ip-allowlist`)
          .set(authHeaders(ownerToken))
          .send({
            ip: '10.0.0.0/24',
            description: 'Office Network',
          });

        assertSuccess(response, 201);
      });

      it('should reject invalid IP', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/ip-allowlist`)
          .set(authHeaders(ownerToken))
          .send({
            ip: 'invalid-ip',
            description: 'Invalid',
          });

        assertValidationError(response);
      });

      it('should rate limit IP additions', async () => {
        const promises = Array(15).fill(null).map((_, i) =>
          request(app)
            .post(`/projects/${projectId}/ip-allowlist`)
            .set(authHeaders(ownerToken))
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

    describe('DELETE /projects/:projectId/ip-allowlist/:id', () => {
      let ipId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO project_ip_allowlist (project_id, ip_address, description)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [projectId, '192.168.1.1', 'Test IP']
        );
        ipId = result.rows[0].id;
      });

      it('should remove IP from allowlist', async () => {
        const response = await request(app)
          .delete(`/projects/${projectId}/ip-allowlist/${ipId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });

      it('should reject remove for non-existent IP', async () => {
        const response = await request(app)
          .delete(`/projects/${projectId}/ip-allowlist/00000000-0000-0000-0000-000000000000`)
          .set(authHeaders(ownerToken));

        assertNotFound(response);
      });
    });
  });

  // ============================================
  // SECRET TEMPLATES
  // ============================================
  describe('Secret Templates', () => {
    describe('GET /projects/:projectId/secret-templates', () => {
      it('should list secret templates', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/secret-templates`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.templates).toBeDefined();
      });
    });

    describe('POST /projects/:projectId/secret-templates', () => {
      it('should create secret template', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-templates`)
          .set(authHeaders(ownerToken))
          .send({
            name: 'API Key Template',
            schema: [
              { key: 'API_KEY', required: true, description: 'The API key' },
              { key: 'API_SECRET', required: true, description: 'The API secret' },
            ],
          });

        assertSuccess(response, 201);
        expect(response.body.template.name).toBe('API Key Template');
      });

      it('should reject template without name', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-templates`)
          .set(authHeaders(ownerToken))
          .send({
            schema: [{ key: 'TEST', required: true }],
          });

        assertValidationError(response);
      });

      it('should reject template without schema', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-templates`)
          .set(authHeaders(ownerToken))
          .send({
            name: 'Empty Template',
          });

        assertValidationError(response);
      });
    });

    describe('DELETE /projects/:projectId/secret-templates/:id', () => {
      let templateId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO secret_templates (project_id, name, schema)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [projectId, 'Test Template', JSON.stringify([{ key: 'TEST' }])]
        );
        templateId = result.rows[0].id;
      });

      it('should delete secret template', async () => {
        const response = await request(app)
          .delete(`/projects/${projectId}/secret-templates/${templateId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });
    });
  });

  // ============================================
  // SECRET ACCESS REQUESTS
  // ============================================
  describe('Secret Access Requests', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'prod', 'main', 'PROD_SECRET', 'secret_value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;
    });

    describe('GET /projects/:projectId/secret-requests', () => {
      it('should list access requests', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/secret-requests`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.requests).toBeDefined();
      });
    });

    describe('POST /projects/:projectId/secret-requests', () => {
      it('should create access request', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests`)
          .set(authHeaders(userToken))
          .send({
            secretId,
            reason: 'Need access for deployment',
            duration: 60, // minutes
          });

        assertSuccess(response, 201);
        expect(response.body.request.status).toBe('pending');
      });

      it('should reject request for non-existent secret', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests`)
          .set(authHeaders(userToken))
          .send({
            secretId: '00000000-0000-0000-0000-000000000000',
            reason: 'Test',
            duration: 60,
          });

        assertNotFound(response);
      });

      it('should reject request without reason', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests`)
          .set(authHeaders(userToken))
          .send({
            secretId,
            duration: 60,
          });

        assertValidationError(response);
      });
    });

    describe('POST /projects/:projectId/secret-requests/:id/approve', () => {
      let requestId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO secret_access_requests (secret_id, user_id, reason, status, requested_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [secretId, regularUser.id, 'Need access', 'pending', new Date(), new Date(Date.now() + 60 * 60 * 1000)]
        );
        requestId = result.rows[0].id;
      });

      it('should approve access request', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests/${requestId}/approve`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.request.status).toBe('approved');
      });

      it('should reject approve as regular member', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests/${requestId}/approve`)
          .set(authHeaders(userToken));

        assertForbidden(response);
      });
    });

    describe('POST /projects/:projectId/secret-requests/:id/deny', () => {
      let requestId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO secret_access_requests (secret_id, user_id, reason, status, requested_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [secretId, regularUser.id, 'Need access', 'pending', new Date(), new Date(Date.now() + 60 * 60 * 1000)]
        );
        requestId = result.rows[0].id;
      });

      it('should deny access request', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/secret-requests/${requestId}/deny`)
          .set(authHeaders(ownerToken))
          .send({
            reason: 'Not authorized',
          });

        assertSuccess(response);
        expect(response.body.request.status).toBe('denied');
      });
    });

    describe('DELETE /projects/:projectId/secret-requests/:id', () => {
      let requestId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO secret_access_requests (secret_id, user_id, reason, status, requested_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [secretId, regularUser.id, 'Need access', 'pending', new Date(), new Date(Date.now() + 60 * 60 * 1000)]
        );
        requestId = result.rows[0].id;
      });

      it('should cancel own request', async () => {
        const response = await request(app)
          .delete(`/projects/${projectId}/secret-requests/${requestId}`)
          .set(authHeaders(userToken));

        assertSuccess(response);
      });
    });
  });

  // ============================================
  // ACCESS REVIEWS
  // ============================================
  describe('Access Reviews', () => {
    describe('GET /projects/:projectId/access-reviews', () => {
      it('should list access reviews', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/access-reviews`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.reviews).toBeDefined();
      });
    });

    describe('POST /projects/:projectId/access-reviews', () => {
      it('should create access review', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/access-reviews`)
          .set(authHeaders(ownerToken))
          .send({
            name: 'Q1 2024 Review',
            description: 'Quarterly access certification',
            dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          });

        assertSuccess(response, 201);
        expect(response.body.review.name).toBe('Q1 2024 Review');
      });

      it('should reject review without name', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/access-reviews`)
          .set(authHeaders(ownerToken))
          .send({
            description: 'Test',
          });

        assertValidationError(response);
      });
    });

    describe('GET /projects/:projectId/access-reviews/:id', () => {
      let reviewId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO access_reviews (project_id, name, description, status, created_at, due_date)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [projectId, 'Test Review', 'Test', 'pending', new Date(), new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)]
        );
        reviewId = result.rows[0].id;
      });

      it('should get access review details', async () => {
        const response = await request(app)
          .get(`/projects/${projectId}/access-reviews/${reviewId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.review.name).toBe('Test Review');
      });
    });

    describe('POST /projects/:projectId/access-reviews/:id/complete', () => {
      let reviewId: string;

      beforeEach(async () => {
        const result = await query(
          `INSERT INTO access_reviews (project_id, name, description, status, created_at, due_date)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [projectId, 'Complete Review', 'Test', 'in_progress', new Date(), new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)]
        );
        reviewId = result.rows[0].id;
      });

      it('should complete access review', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/access-reviews/${reviewId}/complete`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
        expect(response.body.review.status).toBe('completed');
      });
    });

    describe('POST /projects/:projectId/access-reviews/:id/revoke/:requestId', () => {
      let reviewId: string;
      let accessRequestId: string;

      beforeEach(async () => {
        const reviewResult = await query(
          `INSERT INTO access_reviews (project_id, name, description, status, created_at, due_date)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [projectId, 'Revoke Review', 'Test', 'in_progress', new Date(), new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)]
        );
        reviewId = reviewResult.rows[0].id;

        const secretResult = await query(
          `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
           VALUES ($1, 'dev', 'main', 'REVOKE_KEY', 'value', 'private')
           RETURNING id`,
          [projectId]
        );

        const requestResult = await query(
          `INSERT INTO secret_access_requests (secret_id, user_id, reason, status, requested_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [secretResult.rows[0].id, regularUser.id, 'Test', 'approved', new Date(), new Date(Date.now() + 60 * 60 * 1000)]
        );
        accessRequestId = requestResult.rows[0].id;
      });

      it('should revoke just-in-time access', async () => {
        const response = await request(app)
          .post(`/projects/${projectId}/access-reviews/${reviewId}/revoke/${accessRequestId}`)
          .set(authHeaders(ownerToken));

        assertSuccess(response);
      });
    });
  });
});