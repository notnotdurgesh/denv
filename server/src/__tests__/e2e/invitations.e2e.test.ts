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
  assertValidationError,
  assertUnauthorized,
  assertForbidden,
  assertSuccess,
  assertNotFound,
  assertRateLimited,
  randomEmail,
} from './setup';
import { query } from '../../db/db';

describe('Invitations E2E Tests', () => {
  let admin: any;
  let orgOwner: any;
  let orgAdmin: any;
  let regularUser: any;
  let orgId: string;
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

    const org = await createTestOrganization(orgOwner.id, 'Invitation Test Org');
    orgId = org.id;

    // Add admin as org admin
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, orgAdmin.id, 'admin']
    );

    // Add regular user as member
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, regularUser.id, 'member']
    );

    adminToken = await createTestSession(admin.id);
    ownerToken = await createTestSession(orgOwner.id);
    admin2Token = await createTestSession(orgAdmin.id);
    userToken = await createTestSession(regularUser.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // SEND INVITATION
  // ============================================
  describe('POST /invitations/send', () => {
    it('should send invitation as org owner', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'newuser@example.com',
          orgId,
          role: 'member',
        });

      assertSuccess(response, 201);
      expect(response.body.invitation).toHaveProperty('id');
      expect(response.body.invitation.email).toBe('newuser@example.com');
    });

    it('should send invitation as org admin', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(admin2Token))
        .send({
          email: 'admininvited@example.com',
          orgId,
          role: 'member',
        });

      assertSuccess(response, 201);
    });

    it('should reject invitation as regular member', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(userToken))
        .send({
          email: 'memberinvited@example.com',
          orgId,
          role: 'member',
        });

      assertForbidden(response);
    });

    it('should reject invitation without email', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          orgId,
          role: 'member',
        });

      assertValidationError(response);
    });

    it('should reject invitation with invalid email', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'invalid-email',
          orgId,
          role: 'member',
        });

      assertValidationError(response);
    });

    it('should reject invitation to existing user', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: regularUser.email,
          orgId,
          role: 'member',
        });

      expect(response.status).toBe(409);
    });

    it('should reject duplicate pending invitation', async () => {
      // Create pending invitation
      await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'duplicate@example.com',
          orgId,
          role: 'member',
        });

      // Try to send again
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'duplicate@example.com',
          orgId,
          role: 'member',
        });

      expect(response.status).toBe(409);
    });

    it('should reject invitation with invalid role', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'role@example.com',
          orgId,
          role: 'invalid_role',
        });

      assertValidationError(response);
    });

    it('should reject invitation to non-existent org', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'org@example.com',
          orgId: '00000000-0000-0000-0000-000000000000',
          role: 'member',
        });

      assertNotFound(response);
    });

    it('should rate limit email sending', async () => {
      // Make many rapid requests
      const promises = Array(15).fill(null).map((_, i) =>
        request(app)
          .post('/invitations/send')
          .set(authHeaders(ownerToken))
          .send({
            email: `rate${i}@example.com`,
            orgId,
            role: 'member',
          })
      );

      const results = await Promise.all(promises);
      const rateLimited = results.filter(r => r.status === 429);
      expect(rateLimited.length).toBeGreaterThan(0);
    });

    it('should handle SQL injection in email', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: "test@example.com'; DROP TABLE invitations; --",
          orgId,
          role: 'member',
        });

      if (response.status === 201) {
        expect(response.body.invitation.email).not.toContain('DROP TABLE');
      } else {
        assertValidationError(response);
      }
    });
  });

  // ============================================
  // CHECK USER EXISTS
  // ============================================
  describe('GET /invitations/check-user', () => {
    it('should return user exists for existing user', async () => {
      const response = await request(app)
        .get(`/invitations/check-user?email=${encodeURIComponent(regularUser.email)}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.exists).toBe(true);
      expect(response.body.user).toHaveProperty('id');
    });

    it('should return user not exists for new email', async () => {
      const response = await request(app)
        .get('/invitations/check-user?email=nonexistent@example.com')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.exists).toBe(false);
    });

    it('should reject without email parameter', async () => {
      const response = await request(app)
        .get('/invitations/check-user')
        .set(authHeaders(ownerToken));

      assertValidationError(response);
    });
  });

  // ============================================
  // GET INVITATION HISTORY
  // ============================================
  describe('GET /invitations/history', () => {
    it('should get invitation history', async () => {
      // Send some invitations
      await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'history1@example.com',
          orgId,
          role: 'member',
        });

      const response = await request(app)
        .get('/invitations/history')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
      expect(response.body.invitations.length).toBeGreaterThan(0);
    });

    it('should filter history by status', async () => {
      const response = await request(app)
        .get('/invitations/history?status=pending')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });
  });

  // ============================================
  // GET PENDING INVITATIONS
  // ============================================
  describe('GET /invitations/pending', () => {
    it('should get pending invitations for user', async () => {
      // Create invitation
      await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'pending@example.com',
          orgId,
          role: 'member',
        });

      const response = await request(app)
        .get('/invitations/pending')
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });
  });

  // ============================================
  // GET ORG INVITATIONS
  // ============================================
  describe('GET /invitations/org/:orgId', () => {
    it('should get org invitations as admin', async () => {
      await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'orginvite@example.com',
          orgId,
          role: 'member',
        });

      const response = await request(app)
        .get(`/invitations/org/${orgId}`)
        .set(authHeaders(ownerToken));

      assertSuccess(response);
    });

    it('should reject as regular member', async () => {
      const response = await request(app)
        .get(`/invitations/org/${orgId}`)
        .set(authHeaders(userToken));

      assertForbidden(response);
    });
  });

  // ============================================
  // CANCEL INVITATION
  // ============================================
  describe('POST /invitations/cancel', () => {
    let invitationId: string;

    beforeEach(async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'cancel@example.com',
          orgId,
          role: 'member',
        });
      invitationId = response.body.invitation.id;
    });

    it('should cancel invitation as owner', async () => {
      const response = await request(app)
        .post('/invitations/cancel')
        .set(authHeaders(ownerToken))
        .send({
          invitationId,
        });

      assertSuccess(response);

      // Verify cancelled
      const verify = await query('SELECT status FROM invitations WHERE id = $1', [invitationId]);
      expect(verify.rows[0].status).toBe('cancelled');
    });

    it('should cancel invitation as admin', async () => {
      const response = await request(app)
        .post('/invitations/cancel')
        .set(authHeaders(admin2Token))
        .send({
          invitationId,
        });

      assertSuccess(response);
    });

    it('should reject cancel as member', async () => {
      const response = await request(app)
        .post('/invitations/cancel')
        .set(authHeaders(userToken))
        .send({
          invitationId,
        });

      assertForbidden(response);
    });

    it('should reject cancel for non-existent invitation', async () => {
      const response = await request(app)
        .post('/invitations/cancel')
        .set(authHeaders(ownerToken))
        .send({
          invitationId: '00000000-0000-0000-0000-000000000000',
        });

      assertNotFound(response);
    });
  });

  // ============================================
  // ACCEPT INVITATION
  // ============================================
  describe('POST /invitations/accept', () => {
    let invitationId: string;
    let inviteeUser: any;
    let inviteeToken: string;

    beforeEach(async () => {
      inviteeUser = await createTestUser({ email: 'invitee@test.com' });
      inviteeToken = await createTestSession(inviteeUser.id);

      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: inviteeUser.email,
          orgId,
          role: 'member',
        });
      invitationId = response.body.invitation.id;
    });

    it('should accept invitation', async () => {
      const response = await request(app)
        .post('/invitations/accept')
        .set(authHeaders(inviteeToken))
        .send({
          invitationId,
        });

      assertSuccess(response);

      // Verify membership
      const verify = await query(
        'SELECT * FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [orgId, inviteeUser.id]
      );
      expect(verify.rows.length).toBe(1);
    });

    it('should reject accept for non-existent invitation', async () => {
      const response = await request(app)
        .post('/invitations/accept')
        .set(authHeaders(inviteeToken))
        .send({
          invitationId: '00000000-0000-0000-0000-000000000000',
        });

      assertNotFound(response);
    });
  });

  // ============================================
  // ACCEPT INVITATION BY TOKEN
  // ============================================
  describe('POST /invitations/accept-by-token', () => {
    it('should accept invitation by token', async () => {
      const inviteeUser = await createTestUser({ email: 'tokeninvitee@test.com' });
      const inviteeToken = await createTestSession(inviteeUser.id);

      // Create invitation with token
      const inviteResponse = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: inviteeUser.email,
          orgId,
          role: 'member',
        });

      const token = inviteResponse.body.invitation.token;

      const response = await request(app)
        .post('/invitations/accept-by-token')
        .set(authHeaders(inviteeToken))
        .send({
          token,
        });

      assertSuccess(response);
    });
  });

  // ============================================
  // DECLINE INVITATION
  // ============================================
  describe('POST /invitations/decline', () => {
    let invitationId: string;
    let inviteeUser: any;
    let inviteeToken: string;

    beforeEach(async () => {
      inviteeUser = await createTestUser({ email: 'declinee@test.com' });
      inviteeToken = await createTestSession(inviteeUser.id);

      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: inviteeUser.email,
          orgId,
          role: 'member',
        });
      invitationId = response.body.invitation.id;
    });

    it('should decline invitation', async () => {
      const response = await request(app)
        .post('/invitations/decline')
        .set(authHeaders(inviteeToken))
        .send({
          invitationId,
        });

      assertSuccess(response);

      // Verify declined
      const verify = await query('SELECT status FROM invitations WHERE id = $1', [invitationId]);
      expect(verify.rows[0].status).toBe('declined');
    });

    it('should reject decline for non-existent invitation', async () => {
      const response = await request(app)
        .post('/invitations/decline')
        .set(authHeaders(inviteeToken))
        .send({
          invitationId: '00000000-0000-0000-0000-000000000000',
        });

      assertNotFound(response);
    });
  });

  // ============================================
  // EDGE CASES
  // ============================================
  describe('Edge Cases', () => {
    it('should handle concurrent invitation sends', async () => {
      const promises = Array(5).fill(null).map((_, i) =>
        request(app)
          .post('/invitations/send')
          .set(authHeaders(ownerToken))
          .send({
            email: `concurrent${i}@example.com`,
            orgId,
            role: 'member',
          })
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 201).length;
      expect(successCount).toBe(5);
    });

    it('should handle unicode in email', async () => {
      const response = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'unicode@例え.com',
          orgId,
          role: 'member',
        });

      // Should either accept or reject with validation
      expect([201, 400]).toContain(response.status);
    });
  });
});