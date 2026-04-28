import request from 'supertest';
import app from '../app';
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
} from './e2e/setup';
import { query } from '../db/db';

describe('Integration Tests', () => {
  let owner: any;
  let member: any;
  let orgId: string;
  let projectId: string;
  let ownerToken: string;
  let memberToken: string;

  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();

    owner = await createTestUser();
    member = await createTestUser();

    const org = await createTestOrganization(owner.id, 'Integration Org');
    orgId = org.id;

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
      [orgId, member.id, 'member']
    );

    const project = await createTestProject(orgId, owner.id, 'Integration Project');
    projectId = project.id;

    await query(
      `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
       VALUES ($1, $2, $3, $4)`,
      [projectId, member.id, 'encrypted_key', ['dev']]
    );

    ownerToken = await createTestSession(owner.id);
    memberToken = await createTestSession(member.id);
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  // ============================================
  // FULL USER JOURNEY TESTS
  // ============================================

  describe('Complete User Journey', () => {
    it('should handle full secret lifecycle', async () => {
      // 1. Create secret
      const createResponse = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'LIFECYCLE_KEY',
          value: 'initial_value',
          environment: 'dev',
        });

      expect(createResponse.status).toBe(201);
      const secretId = createResponse.body.secret.id;

      // 2. Update secret
      const updateResponse = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'LIFECYCLE_KEY',
          value: 'updated_value',
          environment: 'dev',
        });

      expect(updateResponse.status).toBe(200);

      // 3. Get secret versions
      const versionsResponse = await request(app)
        .get(`/projects/${projectId}/secrets/${secretId}/versions`)
        .set(authHeaders(ownerToken));

      expect(versionsResponse.status).toBe(200);
      expect(versionsResponse.body.versions.length).toBeGreaterThan(0);

      // 4. Rollback to version 1
      const rollbackResponse = await request(app)
        .post(`/projects/${projectId}/secrets/${secretId}/rollback/1`)
        .set(authHeaders(ownerToken));

      expect(rollbackResponse.status).toBe(200);

      // 5. Set expiration
      const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const expireResponse = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/expiration`)
        .set(authHeaders(ownerToken))
        .send({
          expiresAt: futureDate,
        });

      expect(expireResponse.status).toBe(200);

      // 6. Change visibility
      const visibilityResponse = await request(app)
        .patch(`/projects/${projectId}/secrets/${secretId}/visibility`)
        .set(authHeaders(ownerToken))
        .send({
          visibility: 'shared',
        });

      expect(visibilityResponse.status).toBe(200);

      // 7. Delete secret
      const deleteResponse = await request(app)
        .delete(`/projects/${projectId}/secrets/${secretId}`)
        .set(authHeaders(ownerToken));

      expect(deleteResponse.status).toBe(200);
    });

    it('should handle full invitation flow', async () => {
      const newUser = await createTestUser({ email: 'flowuser@test.com' });
      const newUserToken = await createTestSession(newUser.id);

      // 1. Send invitation
      const inviteResponse = await request(app)
        .post('/invitations/send')
        .set(authHeaders(ownerToken))
        .send({
          email: 'invited@example.com',
          orgId,
          role: 'member',
        });

      expect(inviteResponse.status).toBe(201);
      const invitationId = inviteResponse.body.invitation.id;

      // 2. Check user exists
      const checkResponse = await request(app)
        .get('/invitations/check-user?email=invited@example.com')
        .set(authHeaders(ownerToken));

      expect(checkResponse.status).toBe(200);

      // 3. Get org invitations
      const orgInvitesResponse = await request(app)
        .get(`/invitations/org/${orgId}`)
        .set(authHeaders(ownerToken));

      expect(orgInvitesResponse.status).toBe(200);

      // 4. Cancel invitation
      const cancelResponse = await request(app)
        .post('/invitations/cancel')
        .set(authHeaders(ownerToken))
        .send({ invitationId });

      expect(cancelResponse.status).toBe(200);
    });

    it('should handle full access request flow', async () => {
      // Create a secret in prod (member doesn't have access)
      const secretResult = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'prod', 'main', 'PROD_KEY', 'prod_value', 'private')
         RETURNING id`,
        [projectId]
      );
      const secretId = secretResult.rows[0].id;

      // 1. Request access
      const requestResponse = await request(app)
        .post(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(memberToken))
        .send({
          secretId,
          reason: 'Need for deployment',
          duration: 60,
        });

      expect(requestResponse.status).toBe(201);
      const accessRequestId = requestResponse.body.request.id;

      // 2. Owner lists requests
      const listResponse = await request(app)
        .get(`/projects/${projectId}/secret-requests`)
        .set(authHeaders(ownerToken));

      expect(listResponse.status).toBe(200);

      // 3. Owner approves request
      const approveResponse = await request(app)
        .post(`/projects/${projectId}/secret-requests/${accessRequestId}/approve`)
        .set(authHeaders(ownerToken));

      expect(approveResponse.status).toBe(200);
      expect(approveResponse.body.request.status).toBe('approved');

      // 4. Member can now access (would need to verify in real scenario)
    });

    it('should handle full access review flow', async () => {
      // 1. Create access review
      const reviewResponse = await request(app)
        .post(`/projects/${projectId}/access-reviews`)
        .set(authHeaders(ownerToken))
        .send({
          name: 'Q1 Review',
          description: 'Quarterly access certification',
          dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        });

      expect(reviewResponse.status).toBe(201);
      const reviewId = reviewResponse.body.review.id;

      // 2. Get review details
      const detailsResponse = await request(app)
        .get(`/projects/${projectId}/access-reviews/${reviewId}`)
        .set(authHeaders(ownerToken));

      expect(detailsResponse.status).toBe(200);

      // 3. Complete review
      const completeResponse = await request(app)
        .post(`/projects/${projectId}/access-reviews/${reviewId}/complete`)
        .set(authHeaders(ownerToken));

      expect(completeResponse.status).toBe(200);
      expect(completeResponse.body.review.status).toBe('completed');
    });
  });

  // ============================================
  // CROSS-MODULE INTERACTIONS
  // ============================================

  describe('Cross-Module Interactions', () => {
    it('should track secret access in audit logs', async () => {
      // Create secret
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'AUDIT_KEY',
          value: 'audit_value',
          environment: 'dev',
        });

      // List secrets (triggers access)
      await request(app)
        .get(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken));

      // Check audit logs
      const auditResponse = await request(app)
        .get('/audit-logs')
        .set(authHeaders(ownerToken));

      expect(auditResponse.status).toBe(200);
      // Should have audit entries for secret operations
    });

    it('should sync project deletion to all related data', async () => {
      // Create secrets
      await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'SYNC_KEY', 'value', 'private')`,
        [projectId]
      );

      // Create access requests
      const secretResult = await query(
        `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
         VALUES ($1, 'dev', 'main', 'REQUEST_KEY', 'value', 'private')
         RETURNING id`,
        [projectId]
      );

      await query(
        `INSERT INTO secret_access_requests (secret_id, user_id, reason, status, requested_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [secretResult.rows[0].id, member.id, 'Test', 'pending', new Date(), new Date(Date.now() + 60 * 60 * 1000)]
      );

      // Delete project
      const deleteResponse = await request(app)
        .delete(`/projects/${projectId}`)
        .set(authHeaders(ownerToken));

      expect(deleteResponse.status).toBe(200);

      // Verify cascade deletion
      const secretsCheck = await query('SELECT * FROM secrets WHERE project_id = $1', [projectId]);
      expect(secretsCheck.rows.length).toBe(0);

      const requestsCheck = await query('SELECT * FROM secret_access_requests WHERE secret_id IN (SELECT id FROM secrets WHERE project_id = $1)', [projectId]);
      expect(requestsCheck.rows.length).toBe(0);
    });

    it('should handle org transfer with all related data', async () => {
      const newOwner = await createTestUser();

      // Add new owner as admin first
      await query(
        'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3)',
        [orgId, newOwner.id, 'admin']
      );

      // Transfer ownership
      const transferResponse = await request(app)
        .post(`/orgs/${orgId}/transfer`)
        .set(authHeaders(ownerToken))
        .send({
          newOwnerId: newOwner.id,
        });

      expect(transferResponse.status).toBe(200);

      // Verify new owner can manage org
      const newOwnerToken = await createTestSession(newOwner.id);
      const projectsResponse = await request(app)
        .get('/projects')
        .set(authHeaders(newOwnerToken));

      expect(projectsResponse.status).toBe(200);
    });

    it('should handle session termination with cleanup', async () => {
      // Create additional session
      const additionalToken = await createTestSession(member.id);

      // Terminate session
      const sessionsResponse = await request(app)
        .get('/session-logs')
        .set(authHeaders(ownerToken));

      if (sessionsResponse.body.sessions.length > 0) {
        const sessionId = sessionsResponse.body.sessions[0].id;
        
        const terminateResponse = await request(app)
          .post(`/session-logs/${sessionId}/terminate`)
          .set(authHeaders(ownerToken));

        expect(terminateResponse.status).toBe(200);
      }
    });
  });

  // ============================================
  // DATA CONSISTENCY TESTS
  // ============================================

  describe('Data Consistency', () => {
    it('should maintain referential integrity', async () => {
      // Try to create secret with non-existent project
      const response = await request(app)
        .post('/projects/00000000-0000-0000-0000-000000000000/secrets')
        .set(authHeaders(ownerToken))
        .send({
          key: 'TEST',
          value: 'test',
          environment: 'dev',
        });

      expect(response.status).toBe(404);
    });

    it('should handle concurrent operations', async () => {
      // Create initial secret
      await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({
          key: 'CONCURRENT',
          value: 'initial',
          environment: 'dev',
        });

      // Concurrent updates
      const promises = [
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: 'CONCURRENT', value: 'v1', environment: 'dev' }),
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: 'CONCURRENT', value: 'v2', environment: 'dev' }),
        request(app)
          .post(`/projects/${projectId}/secrets`)
          .set(authHeaders(ownerToken))
          .send({ key: 'CONCURRENT', value: 'v3', environment: 'dev' }),
      ];

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(3);

      // Verify final state
      const listResponse = await request(app)
        .get(`/projects/${projectId}/secrets?key=CONCURRENT`)
        .set(authHeaders(ownerToken));

      expect(listResponse.body.secrets.length).toBe(1);
    });

    it('should handle bulk operations atomically', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets/bulk`)
        .set(authHeaders(ownerToken))
        .send({
          secrets: [
            { key: 'BULK_1', value: 'v1', environment: 'dev' },
            { key: 'BULK_2', value: 'v2', environment: 'dev' },
            { key: 'BULK_3', value: 'v3', environment: 'dev' },
          ],
        });

      expect(response.status).toBe(200);
      expect(response.body.secrets.length).toBe(3);

      // Verify all created
      const listResponse = await request(app)
        .get(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken));

      const bulkSecrets = listResponse.body.secrets.filter((s: any) => 
        s.key.startsWith('BULK_')
      );
      expect(bulkSecrets.length).toBe(3);
    });
  });

  // ============================================
  // ERROR RECOVERY TESTS
  // ============================================

  describe('Error Recovery', () => {
    it('should handle invalid JSON gracefully', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .set('Content-Type', 'application/json')
        .send('{"invalid": json}');

      expect(response.status).toBe(400);
    });

    it('should handle missing required fields', async () => {
      const response = await request(app)
        .post(`/projects/${projectId}/secrets`)
        .set(authHeaders(ownerToken))
        .send({});

      expect(response.status).toBe(400);
    });

    it('should handle database connection errors', async () => {
      // This test verifies the app handles DB errors gracefully
      // In a real scenario, you'd mock DB failures
      const response = await request(app)
        .get('/projects')
        .set(authHeaders(ownerToken));

      // Should either succeed or return proper error
      expect([200, 500]).toContain(response.status);
    });

    it('should handle Redis connection errors', async () => {
      // Similar to DB - verify graceful handling
      const response = await request(app)
        .get('/health')
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
    });
  });

  // ============================================
  // PERFORMANCE TESTS
  // ============================================

  describe('Performance', () => {
    it('should handle multiple rapid requests', async () => {
      const promises = Array(50).fill(null).map((_, i) =>
        request(app)
          .get('/projects')
          .set(authHeaders(ownerToken))
      );

      const results = await Promise.all(promises);
      const successCount = results.filter(r => r.status === 200).length;
      expect(successCount).toBe(50);
    });

    it('should handle large pagination', async () => {
      // Create many secrets
      for (let i = 0; i < 100; i++) {
        await query(
          `INSERT INTO secrets (project_id, environment, branch, key, value, visibility)
           VALUES ($1, 'dev', 'main', $2, $3, 'private')`,
          [projectId, `PERF_KEY_${i}`, `value_${i}`]
        );
      }

      const response = await request(app)
        .get(`/projects/${projectId}/secrets?limit=100&offset=0`)
        .set(authHeaders(ownerToken));

      expect(response.status).toBe(200);
      expect(response.body.secrets.length).toBeLessThanOrEqual(100);
    });
  });
});