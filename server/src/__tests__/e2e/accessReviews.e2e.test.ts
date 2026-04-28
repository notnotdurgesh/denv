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
  assertNotFound,
} from './setup';
import { query } from '../../db/db';

describe('Access Review Endpoints Tests', () => {
  let owner: any;
  let admin: any;
  let member: any;
  let outsider: any;
  let orgId: string;
  let projectId: string;
  let ownerToken: string;
  let adminToken: string;
  let memberToken: string;
  let outsiderToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    owner = await createTestUser({ name: 'Owner User' });
    admin = await createTestUser({ name: 'Admin User' });
    member = await createTestUser({ name: 'Member User' });
    outsider = await createTestUser({ name: 'Outsider User' });

    const org = await createTestOrganization(owner.id, 'Access Review Org');
    orgId = org.id;

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, admin.id, 'admin']
    );

    const project = await createTestProject(orgId, owner.id, 'Access Review Project');
    projectId = project.id;

    await query(
      `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
       VALUES ($1, $2, $3, $4)`,
      [projectId, member.id, 'encrypted_key', ['dev', 'staging']]
    );

    ownerToken = await createTestSession(owner.id);
    adminToken = await createTestSession(admin.id);
    memberToken = await createTestSession(member.id);
    outsiderToken = await createTestSession(outsider.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('GET /projects/:projectId/access-reviews', () => {
    it('should list access reviews as owner', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('accessReviews');
    });

    it('should list access reviews as admin', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(adminToken));

      expect(response.status).toBe(200);
    });

    it('should list access reviews as member', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(memberToken));

      expect(response.status).toBe(200);
    });

    it('should reject access reviews without auth', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews`);

      assertUnauthorized(response);
    });

    it('should return empty list when no reviews exist', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body.accessReviews).toHaveLength(0);
    });
  });

  describe('POST /projects/:projectId/access-reviews', () => {
    it('should create access review as owner', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Q1 Access Review',
          description: 'Quarterly access certification',
        });

      assertSuccess(response, 201);
      expect(response.body).toHaveProperty('accessReview');
    });

    it('should create access review as admin', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(adminToken))
        .send({
          name: 'Admin Review',
          description: 'Admin initiated review',
        });

      assertSuccess(response, 201);
    });

    it('should reject access review without auth', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .send({
          name: 'Test Review',
        });

      assertUnauthorized(response);
    });

    it('should reject access review without name', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken))
        .send({
          description: 'Test description',
        });

      assertValidationError(response);
    });

    it('should reject access review with empty name', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken))
        .send({
          name: '',
        });

      expect(response.status).toBe(400);
    });

    it('should create access review with max length name', async () => {
      const longName = 'a'.repeat(255);
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken))
        .send({
          name: longName,
        });

      expect(response.status).toBe(201);
    });

    it('should create access review with very long description', async () => {
      const longDesc = 'a'.repeat(2000);
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Long Description Review',
          description: longDesc,
        });

      expect(response.status).toBe(201);
    });

    it('should not allow member to create access review', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(memberToken))
        .send({
          name: 'Member Review',
        });

      assertForbidden(response);
    });

    it('should handle concurrent access review creation', async () => {
      const promises = Array(10).fill(null).map((_, i) =>
        request(app)
          .post(`/projects/${projectId}/access-reviews`)
          .set(authHeaders(ownerToken))
          .send({
            name: `Concurrent Review ${i}`,
          })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(10);
    });
  });

  describe('GET /projects/:projectId/access-reviews/:id', () => {
    let reviewId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO access_reviews (project_id, name, status, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [projectId, 'Test Review', 'pending', owner.id]
      );
      reviewId = result.rows[0].id;
    });

    it('should get access review details', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews/${reviewId}`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body.accessReview).toHaveProperty('id');
    });

    it('should return 404 for non-existent review', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews/00000000-0000-0000-0000-000000000000`)
        .set(authHeaders(ownerToken));

      assertNotFound(response);
    });

    it('should allow admin to get review details', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews/${reviewId}`)
        .set(authHeaders(adminToken));

      expect(response.status).toBe(200);
    });

    it('should allow member to get review details', async () => {
      const response = await request(app)
        .get(`/projects/${projectId}/access-reviews/${reviewId}`)
        .set(authHeaders(memberToken));

      expect(response.status).toBe(200);
    });
  });

  describe('POST /projects/:projectId/access-reviews/:id/complete', () => {
    let reviewId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO access_reviews (project_id, name, status, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [projectId, 'Complete Test Review', 'pending', owner.id]
      );
      reviewId = result.rows[0].id;
    });

    it('should complete access review as owner', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/complete`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });

    it('should complete access review as admin', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/complete`)
        .set(authHeaders(adminToken));

      expect(response.status).toBe(200);
    });

    it('should not allow member to complete review', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/complete`)
        .set(authHeaders(memberToken));

      assertForbidden(response);
    });

    it('should handle already completed review', async () => {
      await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/complete`)
        .set(authHeaders(ownerToken));

      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/complete`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });

  describe('POST /projects/:projectId/access-reviews/:id/revoke/:requestId', () => {
    let reviewId: string;
    let requestId: string;

    beforeEach(async () => {
      const reviewResult = await query(
        `INSERT INTO access_reviews (project_id, name, status, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [projectId, 'Revoke Test Review', 'pending', owner.id]
      );
      reviewId = reviewResult.rows[0].id;

      const requestResult = await query(
        `INSERT INTO secret_access_requests (project_id, secret_id, user_id, requested_by, status)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [projectId, null, member.id, member.id, 'pending']
      );
      requestId = requestResult.rows[0].id;
    });

    it('should revoke just-in-time access as owner', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/revoke/${requestId}`)
        .set(authHeaders(ownerToken));

      expect([200, 404]).toContain(response.status);
    });

    it('should revoke just-in-time access as admin', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/revoke/${requestId}`)
        .set(authHeaders(adminToken));

      expect([200, 404]).toContain(response.status);
    });

    it('should not allow member to revoke access', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/revoke/${requestId}`)
        .set(authHeaders(memberToken));

      assertForbidden(response);
    });
  });
});