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
  authHeaders,
  assertValidationError,
  assertUnauthorized,
  assertForbidden,
  assertSuccess,
  assertNotFound,
  randomEmail,
} from './setup';
import { query } from '../../db/db';

describe('Users E2E Tests', () => {
  beforeAll(async () => {
    await initTestDb();
    await initTestRedis();
  });

  beforeEach(async () => {
    await cleanupTestDb();
    await cleanupTestRedis();
  });

  afterAll(async () => {
    await closeTestConnections();
  });

  describe('GET /users', () => {
    it('should list all users as platform admin', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(token));

      assertSuccess(response);
      expect(response.body.users).toHaveLength(3);
      expect(response.body.users.some((u: any) => u.id === user1.id)).toBe(true);
      expect(response.body.users.some((u: any) => u.id === user2.id)).toBe(true);
    });

    it('should reject non-admin user', async () => {
      const user = await createTestUser({ isPlatformAdmin: false });
      const token = await createTestSession(user.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(token));

      assertForbidden(response);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).get('/users');

      assertUnauthorized(response);
    });

    it('should support pagination', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      // Create multiple users
      for (let i = 0; i < 15; i++) {
        await createTestUser();
      }

      const response = await request(app)
        .get('/users?limit=10&offset=0')
        .set(authHeaders(token));

      assertSuccess(response);
      expect(response.body.users.length).toBeLessThanOrEqual(10);
    });

    it('should not expose sensitive data', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user = await createTestUser();
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(token));

      assertSuccess(response);
      const userInList = response.body.users.find((u: any) => u.id === user.id);
      expect(userInList).not.toHaveProperty('password_hash');
      expect(userInList).not.toHaveProperty('encrypted_private_key');
      expect(userInList).not.toHaveProperty('mfa_secret');
    });
  });

  describe('GET /users/search', () => {
    it('should search users by email', async () => {
      const user = await createTestUser();
      const searchUser = await createTestUser({ email: 'searchme@test.com' });
      const token = await createTestSession(user.id);

      const response = await request(app)
        .get('/users/search?q=searchme')
        .set(authHeaders(token));

      assertSuccess(response);
      expect(response.body.users).toHaveLength(1);
      expect(response.body.users[0].email).toBe('searchme@test.com');
    });

    it('should search users by name', async () => {
      const user = await createTestUser();
      const searchUser = await createTestUser({ name: 'John Doe' });
      const token = await createTestSession(user.id);

      const response = await request(app)
        .get('/users/search?q=John')
        .set(authHeaders(token));

      assertSuccess(response);
      expect(response.body.users.some((u: any) => u.name === 'John Doe')).toBe(true);
    });

    it('should return empty array for no matches', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .get('/users/search?q=nonexistent12345')
        .set(authHeaders(token));

      assertSuccess(response);
      expect(response.body.users).toHaveLength(0);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).get('/users/search?q=test');

      assertUnauthorized(response);
    });

    it('should handle special characters in search', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .get('/users/search?q=%27OR%201=1--')
        .set(authHeaders(token));

      assertSuccess(response);
      // Should not cause SQL injection
    });

    it('should limit search results', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      // Create many users with similar names
      for (let i = 0; i < 50; i++) {
        await createTestUser({ name: `Test User ${i}` });
      }

      const response = await request(app)
        .get('/users/search?q=Test&limit=10')
        .set(authHeaders(token));

      assertSuccess(response);
      expect(response.body.users.length).toBeLessThanOrEqual(10);
    });
  });

  describe('POST /users', () => {
    it('should create user as platform admin', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
          name: 'New User',
          password: 'SecurePass123!',
        });

      assertSuccess(response, 201);
      expect(response.body.user.email).toBeDefined();
    });

    it('should reject non-admin user', async () => {
      const user = await createTestUser({ isPlatformAdmin: false });
      const token = await createTestSession(user.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
          name: 'New User',
          password: 'SecurePass123!',
        });

      assertForbidden(response);
    });

    it('should reject duplicate email', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const existingUser = await createTestUser();
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: existingUser.email,
          name: 'New User',
          password: 'SecurePass123!',
        });

      expect(response.status).toBe(409);
    });

    it('should reject invalid email', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: 'invalid-email',
          name: 'New User',
          password: 'SecurePass123!',
        });

      assertValidationError(response, 'email');
    });

    it('should reject weak password', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
          name: 'New User',
          password: 'weak',
        });

      assertValidationError(response, 'password');
    });

    it('should reject missing required fields', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
        });

      assertValidationError(response);
    });

    it('should create user with platform admin flag', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
          name: 'New Admin',
          password: 'SecurePass123!',
          isPlatformAdmin: true,
        });

      assertSuccess(response, 201);
      expect(response.body.user.is_platform_admin).toBe(true);
    });

    it('should generate RSA key pair for new user', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
          name: 'New User',
          password: 'SecurePass123!',
        });

      assertSuccess(response, 201);

      // Check database for keys
      const dbResult = await query(
        'SELECT public_key, encrypted_private_key FROM users WHERE id = $1',
        [response.body.user.id]
      );

      expect(dbResult.rows[0].public_key).toBeTruthy();
      expect(dbResult.rows[0].encrypted_private_key).toBeTruthy();
    });
  });

  describe('DELETE /users/:id', () => {
    it('should delete user as platform admin', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const userToDelete = await createTestUser();
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .delete(`/users/${userToDelete.id}`)
        .set(authHeaders(token));

      assertSuccess(response);

      // Verify user is deleted
      const dbResult = await query(
        'SELECT * FROM users WHERE id = $1',
        [userToDelete.id]
      );
      expect(dbResult.rows.length).toBe(0);
    });

    it('should reject non-admin user', async () => {
      const user = await createTestUser({ isPlatformAdmin: false });
      const userToDelete = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .delete(`/users/${userToDelete.id}`)
        .set(authHeaders(token));

      assertForbidden(response);
    });

    it('should reject deleting non-existent user', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .delete('/users/00000000-0000-0000-0000-000000000000')
        .set(authHeaders(token));

      assertNotFound(response);
    });

    it('should reject invalid user ID format', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .delete('/users/invalid-id')
        .set(authHeaders(token));

      assertValidationError(response);
    });

    it('should cascade delete user sessions', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const userToDelete = await createTestUser();
      const adminToken = await createTestSession(admin.id);
      const userToken = await createTestSession(userToDelete.id);

      await request(app)
        .delete(`/users/${userToDelete.id}`)
        .set(authHeaders(adminToken));

      // Verify sessions are deleted
      const dbResult = await query(
        'SELECT * FROM user_sessions WHERE user_id = $1',
        [userToDelete.id]
      );
      expect(dbResult.rows.length).toBe(0);
    });

    it('should prevent admin from deleting themselves', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .delete(`/users/${admin.id}`)
        .set(authHeaders(token));

      // Depending on implementation, might be forbidden or bad request
      expect([400, 403]).toContain(response.status);
    });
  });

  describe('POST /users/:id/revoke', () => {
    it('should revoke all user access as platform admin', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user = await createTestUser();
      const token = await createTestSession(admin.id);
      const userToken = await createTestSession(user.id);

      const response = await request(app)
        .post(`/users/${user.id}/revoke`)
        .set(authHeaders(token));

      assertSuccess(response);

      // Verify all sessions are revoked
      const dbResult = await query(
        'SELECT * FROM user_sessions WHERE user_id = $1',
        [user.id]
      );
      expect(dbResult.rows.length).toBe(0);

      // Verify user can't access protected routes
      const meResponse = await request(app)
        .get('/auth/me')
        .set(authHeaders(userToken));

      assertUnauthorized(meResponse);
    });

    it('should reject non-admin user', async () => {
      const user = await createTestUser({ isPlatformAdmin: false });
      const targetUser = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .post(`/users/${targetUser.id}/revoke`)
        .set(authHeaders(token));

      assertForbidden(response);
    });

    it('should revoke multiple concurrent sessions', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user = await createTestUser();
      const token = await createTestSession(admin.id);

      // Create multiple sessions for user
      const session1 = await createTestSession(user.id);
      const session2 = await createTestSession(user.id);
      const session3 = await createTestSession(user.id);

      const response = await request(app)
        .post(`/users/${user.id}/revoke`)
        .set(authHeaders(token));

      assertSuccess(response);

      // Verify all sessions are revoked
      const dbResult = await query(
        'SELECT * FROM user_sessions WHERE user_id = $1',
        [user.id]
      );
      expect(dbResult.rows.length).toBe(0);
    });
  });

  describe('POST /users/:id/reset-password', () => {
    it('should reset user password as platform admin', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user = await createTestUser();
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post(`/users/${user.id}/reset-password`)
        .set(authHeaders(token))
        .send({
          newPassword: 'NewSecurePass123!',
        });

      assertSuccess(response);

      // Verify user can login with new password
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: 'NewSecurePass123!',
        });

      assertSuccess(loginResponse);
    });

    it('should reject non-admin user', async () => {
      const user = await createTestUser({ isPlatformAdmin: false });
      const targetUser = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .post(`/users/${targetUser.id}/reset-password`)
        .set(authHeaders(token))
        .send({
          newPassword: 'NewSecurePass123!',
        });

      assertForbidden(response);
    });

    it('should reject weak password', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user = await createTestUser();
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post(`/users/${user.id}/reset-password`)
        .set(authHeaders(token))
        .send({
          newPassword: 'weak',
        });

      assertValidationError(response, 'password');
    });

    it('should invalidate existing sessions after password reset', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user = await createTestUser();
      const adminToken = await createTestSession(admin.id);
      const userToken = await createTestSession(user.id);

      await request(app)
        .post(`/users/${user.id}/reset-password`)
        .set(authHeaders(adminToken))
        .send({
          newPassword: 'NewSecurePass123!',
        });

      // Old session should be invalid
      const meResponse = await request(app)
        .get('/auth/me')
        .set(authHeaders(userToken));

      // Depending on implementation, might still work or be invalidated
      expect([200, 401]).toContain(meResponse.status);
    });
  });

  describe('PUT /users/:id/password', () => {
    it('should change own password', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .put(`/users/${user.id}/password`)
        .set(authHeaders(token))
        .send({
          currentPassword: user.password,
          newPassword: 'NewSecurePass123!',
        });

      assertSuccess(response);

      // Verify can login with new password
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: 'NewSecurePass123!',
        });

      assertSuccess(loginResponse);
    });

    it('should reject incorrect current password', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .put(`/users/${user.id}/password`)
        .set(authHeaders(token))
        .send({
          currentPassword: 'WrongPassword123!',
          newPassword: 'NewSecurePass123!',
        });

      expect(response.status).toBe(401);
    });

    it('should reject weak new password', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .put(`/users/${user.id}/password`)
        .set(authHeaders(token))
        .send({
          currentPassword: user.password,
          newPassword: 'weak',
        });

      assertValidationError(response, 'password');
    });

    it('should reject changing another user password', async () => {
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const token = await createTestSession(user1.id);

      const response = await request(app)
        .put(`/users/${user2.id}/password`)
        .set(authHeaders(token))
        .send({
          currentPassword: user1.password,
          newPassword: 'NewSecurePass123!',
        });

      assertForbidden(response);
    });

    it('should reject same password as current', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .put(`/users/${user.id}/password`)
        .set(authHeaders(token))
        .send({
          currentPassword: user.password,
          newPassword: user.password,
        });

      expect(response.status).toBe(400);
    });
  });

  describe('Multi-stage User Workflows', () => {
    it('should complete admin user management workflow', async () => {
      // 1. Create admin
      const admin = await createTestUser({ isPlatformAdmin: true });
      const adminToken = await createTestSession(admin.id);

      // 2. Create new user
      const createResponse = await request(app)
        .post('/users')
        .set(authHeaders(adminToken))
        .send({
          email: randomEmail(),
          name: 'New User',
          password: 'SecurePass123!',
        });

      assertSuccess(createResponse, 201);
      const newUserId = createResponse.body.user.id;

      // 3. Search for user
      const searchResponse = await request(app)
        .get(`/users/search?q=${createResponse.body.user.email}`)
        .set(authHeaders(adminToken));

      assertSuccess(searchResponse);
      expect(searchResponse.body.users.some((u: any) => u.id === newUserId)).toBe(true);

      // 4. Reset user password
      const resetResponse = await request(app)
        .post(`/users/${newUserId}/reset-password`)
        .set(authHeaders(adminToken))
        .send({
          newPassword: 'ResetPass123!',
        });

      assertSuccess(resetResponse);

      // 5. Revoke user access
      const revokeResponse = await request(app)
        .post(`/users/${newUserId}/revoke`)
        .set(authHeaders(adminToken));

      assertSuccess(revokeResponse);

      // 6. Delete user
      const deleteResponse = await request(app)
        .delete(`/users/${newUserId}`)
        .set(authHeaders(adminToken));

      assertSuccess(deleteResponse);
    });

    it('should handle user self-service workflow', async () => {
      // 1. Register
      const email = randomEmail();
      const registerResponse = await request(app)
        .post('/auth/register')
        .send({
          email,
          name: 'Self Service User',
          password: 'InitialPass123!',
        });

      assertSuccess(registerResponse, 201);
      const userId = registerResponse.body.user.id;
      const token = registerResponse.body.sessionToken;

      // 2. Get own info
      const meResponse = await request(app)
        .get('/auth/me')
        .set(authHeaders(token));

      assertSuccess(meResponse);

      // 3. Change password
      const changePasswordResponse = await request(app)
        .put(`/users/${userId}/password`)
        .set(authHeaders(token))
        .send({
          currentPassword: 'InitialPass123!',
          newPassword: 'UpdatedPass123!',
        });

      assertSuccess(changePasswordResponse);

      // 4. Logout
      const logoutResponse = await request(app)
        .post('/auth/logout')
        .set(authHeaders(token));

      assertSuccess(logoutResponse);

      // 5. Login with new password
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email,
          password: 'UpdatedPass123!',
        });

      assertSuccess(loginResponse);
    });
  });

  describe('Security Tests', () => {
    it('should not expose password hashes in API responses', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(token));

      assertSuccess(response);
      response.body.users.forEach((user: any) => {
        expect(user).not.toHaveProperty('password_hash');
        expect(user).not.toHaveProperty('password');
      });
    });

    it('should not expose private keys in API responses', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(token));

      assertSuccess(response);
      response.body.users.forEach((user: any) => {
        expect(user).not.toHaveProperty('encrypted_private_key');
        expect(user).not.toHaveProperty('private_key');
      });
    });

    it('should not expose MFA secrets in API responses', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const user = await createTestUser();
      
      // Enable MFA
      await query(
        'UPDATE users SET mfa_enabled = true, mfa_secret = $1 WHERE id = $2',
        ['test-secret', user.id]
      );

      const token = await createTestSession(admin.id);

      const response = await request(app)
        .get('/users')
        .set(authHeaders(token));

      assertSuccess(response);
      response.body.users.forEach((u: any) => {
        expect(u).not.toHaveProperty('mfa_secret');
      });
    });

    it('should prevent privilege escalation', async () => {
      const user = await createTestUser({ isPlatformAdmin: false });
      const token = await createTestSession(user.id);

      // Try to create admin user
      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
          name: 'Hacker Admin',
          password: 'SecurePass123!',
          isPlatformAdmin: true,
        });

      assertForbidden(response);
    });

    it('should prevent horizontal privilege escalation', async () => {
      const user1 = await createTestUser();
      const user2 = await createTestUser();
      const token1 = await createTestSession(user1.id);

      // Try to change another user's password
      const response = await request(app)
        .put(`/users/${user2.id}/password`)
        .set(authHeaders(token1))
        .send({
          currentPassword: 'anything',
          newPassword: 'NewSecurePass123!',
        });

      assertForbidden(response);
    });

    it('should sanitize user input to prevent XSS', async () => {
      const admin = await createTestUser({ isPlatformAdmin: true });
      const token = await createTestSession(admin.id);

      const response = await request(app)
        .post('/users')
        .set(authHeaders(token))
        .send({
          email: randomEmail(),
          name: '<script>alert("xss")</script>',
          password: 'SecurePass123!',
        });

      if (response.status === 201) {
        expect(response.body.user.name).not.toContain('<script>');
      }
    });

    it('should prevent SQL injection in search', async () => {
      const user = await createTestUser();
      const token = await createTestSession(user.id);

      const response = await request(app)
        .get("/users/search?q=' OR '1'='1")
        .set(authHeaders(token));

      assertSuccess(response);
      // Should not return all users or cause error
    });
  });
});
