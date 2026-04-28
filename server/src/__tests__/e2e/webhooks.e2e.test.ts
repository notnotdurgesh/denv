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

describe('Webhook Endpoints Tests', () => {
  let owner: any;
  let admin: any;
  let member: any;
  let orgId: string;
  let projectId: string;
  let ownerToken: string;
  let adminToken: string;
  let memberToken: string;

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

    const org = await createTestOrganization(owner.id, 'Webhook Org');
    orgId = org.id;

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, admin.id, 'admin']
    );
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, member.id, 'member']
    );

    const project = await createTestProject(orgId, owner.id, 'Webhook Project');
    projectId = project.id;

    ownerToken = await createTestSession(owner.id);
    adminToken = await createTestSession(admin.id);
    memberToken = await createTestSession(member.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('POST /projects/:id/webhooks', () => {
    it('should create webhook as project member', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Test Webhook',
          url: 'https://example.com/webhook',
          events: ['secret.created', 'secret.updated'],
        });

      assertSuccess(response, 201);
      expect(response.body).toHaveProperty('webhook');
    });

    it('should create webhook as org admin', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(adminToken))
        .send({
          name: 'Admin Webhook',
          url: 'https://example.com/webhook2',
          events: ['secret.deleted'],
        });

      assertSuccess(response, 201);
    });

    it('should reject webhook without auth', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .send({
          name: 'Test Webhook',
          url: 'https://example.com/webhook',
          events: ['secret.created'],
        });

      assertUnauthorized(response);
    });

    it('should reject webhook with invalid URL', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Invalid Webhook',
          url: 'not-a-url',
          events: ['secret.created'],
        });

      expect(response.status).toBe(400);
    });

    it('should reject webhook with invalid events', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Test Webhook',
          url: 'https://example.com/webhook',
          events: ['invalid.event'],
        });

      expect(response.status).toBe(400);
    });

    it('should reject webhook without required fields', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Incomplete Webhook',
        });

      assertValidationError(response);
    });

    it('should reject webhook with unsupported event type', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Test Webhook',
          url: 'https://example.com/webhook',
          events: ['user.deleted'],
        });

      expect(response.status).toBe(400);
    });

    it('should create webhook with all event types', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Full Webhook',
          url: 'https://example.com/webhook',
          events: [
            'secret.created',
            'secret.updated',
            'secret.deleted',
            'secret.accessed',
          ],
        });

      assertSuccess(response, 201);
    });

    it('should create webhook with empty events array', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'No Events Webhook',
          url: 'https://example.com/webhook',
          events: [],
        });

      assertSuccess(response, 201);
    });

    it('should reject webhook with non-array events', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Test Webhook',
          url: 'https://example.com/webhook',
          events: 'secret.created',
        });

      expect(response.status).toBe(400);
    });

    it('should handle multiple webhook creation', async () => {
      const results = await Promise.all([
        request(app)
          .post(`/projects/${projectId}/webhooks`)
          .set(authHeaders(ownerToken))
          .send({
            name: 'Webhook 1',
            url: 'https://example.com/webhook1',
            events: ['secret.created'],
          }),
        request(app)
          .post(`/projects/${projectId}/webhooks`)
          .set(authHeaders(ownerToken))
          .send({
            name: 'Webhook 2',
            url: 'https://example.com/webhook2',
            events: ['secret.updated'],
          }),
      ]);

      expect(results.every(r => r.status === 201)).toBe(true);
    });

    it('should reject duplicate webhook names', async () => {
      const name = `Duplicate-${Date.now()}`;
      
      await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name,
          url: 'https://example.com/webhook1',
          events: ['secret.created'],
        });

      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name,
          url: 'https://example.com/webhook2',
          events: ['secret.created'],
        });

      expect(response.status).toBe(409);
    });

    it('should handle webhook with very long URL', async () => {
      const longUrl = 'https://example.com/' + 'a'.repeat(2000);
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Long URL Webhook',
          url: longUrl,
          events: ['secret.created'],
        });

      expect(response.status).toBe(201);
    });

    it('should create webhook with HTTPS URL', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'HTTPS Webhook',
          url: 'https://secure.example.com/webhook',
          events: ['secret.created'],
        });

      assertSuccess(response, 201);
    });

    it('should reject webhook with HTTP URL', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'HTTP Webhook',
          url: 'http://insecure.example.com/webhook',
          events: ['secret.created'],
        });

      expect(response.status).toBe(400);
    });

    it('should not allow member to create webhook', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(memberToken))
        .send({
          name: 'Member Webhook',
          url: 'https://example.com/webhook',
          events: ['secret.created'],
        });

      assertForbidden(response);
    });
  });
});