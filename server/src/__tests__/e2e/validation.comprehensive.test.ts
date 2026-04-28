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
  assertSuccess,
} from './setup';
import { query } from '../../db/db';

describe('Validation Comprehensive Tests', () => {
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
    const org = await createTestOrganization(user.id, 'Validation Org');
    orgId = org.id;
    const project = await createTestProject(orgId, user.id, 'Validation Project');
    projectId = project.id;
    userToken = await createTestSession(user.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // AUTH VALIDATION
  // ============================================
  describe('POST /auth/register', () => {
    it('should reject missing email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject missing name', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject missing password', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: 'Test' });
      assertValidationError(response);
    });

    it('should reject invalid email format', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'not-an-email', name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject email with spaces', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test @test.com', name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject email without @', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'testtest.com', name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject email without domain', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@', name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject short password', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: 'Test', password: 'short' });
      assertValidationError(response);
    });

    it('should reject password without uppercase', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: 'Test', password: 'password123!' });
      assertValidationError(response);
    });

    it('should reject password without lowercase', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: 'Test', password: 'PASSWORD123!' });
      assertValidationError(response);
    });

    it('should reject password without number', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: 'Test', password: 'Password!' });
      assertValidationError(response);
    });

    it('should reject password without special char', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: 'Test', password: 'Password123' });
      assertValidationError(response);
    });

    it('should reject empty name', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: '', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject name with only spaces', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: '   ', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject very long email', async () => {
      const longEmail = 'a'.repeat(300) + '@test.com';
      const response = await request(app)
        .post('/auth/register')
        .send({ email: longEmail, name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject very long name', async () => {
      const longName = 'a'.repeat(300);
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: longName, password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject very long password', async () => {
      const longPassword = 'Pass123!' + 'a'.repeat(300);
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 'test@test.com', name: 'Test', password: longPassword });
      assertValidationError(response);
    });

    it('should reject null email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: null, name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject undefined email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: undefined, name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject numeric email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: 12345, name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject array as email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: ['test@test.com'], name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject object as email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({ email: { value: 'test@test.com' }, name: 'Test', password: 'Pass123!' });
      assertValidationError(response);
    });
  });

  describe('POST /auth/login', () => {
    it('should reject missing email', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({ password: 'Pass123!' });
      assertValidationError(response);
    });

    it('should reject missing password', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({ email: 'test@test.com' });
      assertValidationError(response);
    });

    it('should reject empty credentials', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({});
      assertValidationError(response);
    });
  });

  // ============================================
  // ORGANIZATION VALIDATION
  // ============================================
  describe('POST /orgs', () => {
    it('should reject missing name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({});
      assertValidationError(response);
    });

    it('should reject empty name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: '' });
      assertValidationError(response);
    });

    it('should reject name with only spaces', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: '   ' });
      assertValidationError(response);
    });

    it('should reject very long name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: 'a'.repeat(300) });
      assertValidationError(response);
    });

    it('should reject null name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: null });
      assertValidationError(response);
    });

    it('should reject numeric name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: 12345 });
      assertValidationError(response);
    });

    it('should reject array as name', async () => {
      const response = await request(app)
        .post('/orgs')
        .set(authHeaders(userToken))
        .send({ name: ['Org Name'] });
      assertValidationError(response);
    });
  });

  describe('POST /orgs/:id/members', () => {
    it('should reject missing userId', async () => {
      const response = await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({ role: 'member' });
      assertValidationError(response);
    });

    it('should reject missing role', async () => {
      const newUser = await createTestUser();
      const response = await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id });
      assertValidationError(response);
    });

    it('should reject invalid role', async () => {
      const newUser = await createTestUser();
      const response = await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, role: 'invalid_role' });
      assertValidationError(response);
    });

    it('should reject invalid userId format', async () => {
      const response = await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: 'not-a-uuid', role: 'member' });
      assertValidationError(response);
    });

    it('should reject empty userId', async () => {
      const response = await request(app)
        .post(`/orgs/${orgId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: '', role: 'member' });
      assertValidationError(response);
    });
  });

  // ============================================
  // PROJECT VALIDATION
  // ============================================
  describe('POST /projects', () => {
    it('should reject missing name', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ orgId });
      assertValidationError(response);
    });

    it('should reject missing orgId', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'Project' });
      assertValidationError(response);
    });

    it('should reject empty name', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: '', orgId });
      assertValidationError(response);
    });

    it('should reject invalid orgId format', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'Project', orgId: 'not-a-uuid' });
      assertValidationError(response);
    });

    it('should reject very long project name', async () => {
      const response = await request(app)
        .post('/projects')
        .set(authHeaders(userToken))
        .send({ name: 'a'.repeat(300), orgId });
      assertValidationError(response);
    });
  });

  describe('POST /projects/:id/members', () => {
    it('should reject missing userId', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/members`)
        .set(authHeaders(userToken))
        .send({ environments: ['dev'] });
      assertValidationError(response);
    });

    it('should reject missing environments', async () => {
      const newUser = await createTestUser();
      const response = await request(app)
        .post(`/projects/${projectId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id });
      assertValidationError(response);
    });

    it('should reject empty environments array', async () => {
      const newUser = await createTestUser();
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [orgId, newUser.id, 'member']
      );

      const response = await request(app)
        .post(`/projects/${projectId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, environments: [] });
      assertValidationError(response);
    });

    it('should reject invalid environment name', async () => {
      const newUser = await createTestUser();
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [orgId, newUser.id, 'member']
      );

      const response = await request(app)
        .post(`/projects/${projectId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, environments: ['invalid_env'] });
      assertValidationError(response);
    });

    it('should reject non-array environments', async () => {
      const newUser = await createTestUser();
      const response = await request(app)
        .post(`/projects/${projectId}/members`)
        .set(authHeaders(userToken))
        .send({ userId: newUser.id, environments: 'dev' });
      assertValidationError(response);
    });
  });

  // ============================================
  // SECRET VALIDATION
  // ============================================
  describe('POST /projects/:projectId/secrets', () => {
    it('should reject missing key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ value: 'value', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject missing value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'KEY', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject missing environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'KEY', value: 'value' });
      assertValidationError(response);
    });

    it('should reject empty key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: '', value: 'value', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject empty value', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'KEY', value: '', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject invalid environment', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'KEY', value: 'value', environment: 'invalid' });
      assertValidationError(response);
    });

    it('should reject invalid visibility', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'KEY', value: 'value', environment: 'dev', visibility: 'invalid' });
      assertValidationError(response);
    });

    it('should reject key with spaces', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'KEY WITH SPACES', value: 'value', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject key starting with number', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: '1KEY', value: 'value', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject very long key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 'A'.repeat(300), value: 'value', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject null key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: null, value: 'value', environment: 'dev' });
      assertValidationError(response);
    });

    it('should reject numeric key', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(userToken))
        .send({ key: 12345, value: 'value', environment: 'dev' });
      assertValidationError(response);
    });
  });

  describe('POST /projects/:projectId/secrets/bulk', () => {
    it('should reject missing secrets array', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(userToken))
        .send({});
      assertValidationError(response);
    });

    it('should reject non-array secrets', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(userToken))
        .send({ secrets: 'not-an-array' });
      assertValidationError(response);
    });

    it('should reject invalid secret in array', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(userToken))
        .send({
          secrets: [
            { key: 'VALID', value: 'value', environment: 'dev' },
            { key: '', value: 'value', environment: 'dev' }, // Invalid
          ],
        });
      assertValidationError(response);
    });
  });

  describe('PATCH /projects/:projectId/secrets/:secretId/expiration', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'EXPIRE_KEY', 'value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;
    });

    it('should reject past date', async () => {
      const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(userToken))
        .send({ expiresAt: pastDate });
      assertValidationError(response);
    });

    it('should reject invalid date format', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(userToken))
        .send({ expiresAt: 'not-a-date' });
      assertValidationError(response);
    });

    it('should reject numeric date', async () => {
      const response = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(userToken))
        .send({ expiresAt: 12345 });
      assertValidationError(response);
    });
  });

  // ============================================
  // INVITATION VALIDATION
  // ============================================
  describe('POST /invitations/send', () => {
    it('should reject missing email', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({ orgId, role: 'member' });
      assertValidationError(response);
    });

    it('should reject missing orgId', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({ email: 'test@test.com', role: 'member' });
      assertValidationError(response);
    });

    it('should reject missing role', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({ email: 'test@test.com', orgId });
      assertValidationError(response);
    });

    it('should reject invalid email', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({ email: 'not-an-email', orgId, role: 'member' });
      assertValidationError(response);
    });

    it('should reject invalid role', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({ email: 'test@test.com', orgId, role: 'invalid' });
      assertValidationError(response);
    });
  });

  // ============================================
  // IP ALLOWLIST VALIDATION
  // ============================================
  describe('POST /projects/:projectId/ip-allowlist', () => {
    it('should reject missing ip', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/ip-allowlist`)
        .set(authHeaders(userToken))
        .send({ description: 'Test' });
      assertValidationError(response);
    });

    it('should reject invalid IP format', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/ip-allowlist`)
        .set(authHeaders(userToken))
        .send({ ip: 'not-an-ip', description: 'Test' });
      assertValidationError(response);
    });

    it('should reject invalid CIDR', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/ip-allowlist`)
        .set(authHeaders(userToken))
        .send({ ip: '192.168.1.1/99', description: 'Test' });
      assertValidationError(response);
    });

    it('should reject IP with letters', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/ip-allowlist`)
        .set(authHeaders(userToken))
        .send({ ip: '192.168.1.abc', description: 'Test' });
      assertValidationError(response);
    });

    it('should reject IP out of range', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/ip-allowlist`)
        .set(authHeaders(userToken))
        .send({ ip: '999.999.999.999', description: 'Test' });
      assertValidationError(response);
    });
  });

  // ============================================
  // ACCESS REQUEST VALIDATION
  // ============================================
  describe('POST /projects/:projectId/secret-requests', () => {
    let secretId: string;

    beforeEach(async () => {
      const result = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'prod', 'main', 'PROD_KEY', 'value', 'private')
         RETURNING id`,
        [projectId]
      );
      secretId = result.rows[0].id;
    });

    it('should reject missing secretId', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(userToken))
        .send({ reason: 'Need access', duration: 60 });
      assertValidationError(response);
    });

    it('should reject missing reason', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(userToken))
        .send({ secretId, duration: 60 });
      assertValidationError(response);
    });

    it('should reject missing duration', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(userToken))
        .send({ secretId, reason: 'Need access' });
      assertValidationError(response);
    });

    it('should reject empty reason', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(userToken))
        .send({ secretId, reason: '', duration: 60 });
      assertValidationError(response);
    });

    it('should reject negative duration', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(userToken))
        .send({ secretId, reason: 'Need access', duration: -60 });
      assertValidationError(response);
    });

    it('should reject zero duration', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(userToken))
        .send({ secretId, reason: 'Need access', duration: 0 });
      assertValidationError(response);
    });

    it('should reject very long duration', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(userToken))
        .send({ secretId, reason: 'Need access', duration: 999999 });
      assertValidationError(response);
    });
  });

  // ============================================
  // WEBHOOK VALIDATION
  // ============================================
  describe('POST /projects/:id/webhooks', () => {
    it('should reject missing url', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(userToken))
        .send({ events: ['secret.created'] });
      assertValidationError(response);
    });

    it('should reject missing events', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(userToken))
        .send({ url: 'https://example.com/webhook' });
      assertValidationError(response);
    });

    it('should reject invalid URL', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(userToken))
        .send({ url: 'not-a-url', events: ['secret.created'] });
      assertValidationError(response);
    });

    it('should reject non-HTTPS URL', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(userToken))
        .send({ url: 'http://example.com/webhook', events: ['secret.created'] });
      assertValidationError(response);
    });

    it('should reject empty events array', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(userToken))
        .send({ url: 'https://example.com/webhook', events: [] });
      assertValidationError(response);
    });

    it('should reject invalid event type', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/webhooks`)
        .set(authHeaders(userToken))
        .send({ url: 'https://example.com/webhook', events: ['invalid.event'] });
      assertValidationError(response);
    });
  });
});