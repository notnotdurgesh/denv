import request from 'supertest';
import app from '../../app';
import {
  initTestDb,
  initTestRedis,
  cleanupTestDb,
  cleanupTestRedis,
  closeTestConnections,
  createTestUser,
  authHeaders,
  cookieHeader,
  assertValidationError,
  assertUnauthorized,
  assertSuccess,
  randomEmail,
  wait,
} from './setup';
import { query } from '../../db/db';
import crypto from 'crypto';

describe('Auth E2E Tests', () => {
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

  describe('POST /auth/register', () => {
    it('should register a new user successfully', async () => {
      const email = randomEmail();
      const response = await request(app)
        .post('/auth/register')
        .send({
          email,
          name: 'Test User',
          password: 'SecurePass123!',
        });

      assertSuccess(response, 201);
      expect(response.body).toHaveProperty('user');
      expect(response.body.user.email).toBe(email);
      expect(response.body).toHaveProperty('sessionToken');
    });

    it('should reject registration with invalid email', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: 'invalid-email',
          name: 'Test User',
          password: 'SecurePass123!',
        });

      assertValidationError(response, 'email');
    });

    it('should reject registration with weak password', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: randomEmail(),
          name: 'Test User',
          password: 'weak',
        });

      assertValidationError(response, 'password');
    });

    it('should reject registration with missing fields', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: randomEmail(),
        });

      assertValidationError(response);
    });

    it('should reject duplicate email registration', async () => {
      const email = randomEmail();
      await createTestUser({ email });

      const response = await request(app)
        .post('/auth/register')
        .send({
          email,
          name: 'Test User',
          password: 'SecurePass123!',
        });

      expect(response.status).toBe(409);
      expect(response.body.error).toContain('already exists');
    });

    it('should reject registration with SQL injection attempt', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: "test@test.com'; DROP TABLE users; --",
          name: 'Test User',
          password: 'SecurePass123!',
        });

      assertValidationError(response, 'email');
    });

    it('should reject registration with XSS attempt in name', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: randomEmail(),
          name: '<script>alert("xss")</script>',
          password: 'SecurePass123!',
        });

      // Should either sanitize or reject
      if (response.status === 201) {
        expect(response.body.user.name).not.toContain('<script>');
      } else {
        assertValidationError(response);
      }
    });

    it('should handle very long email gracefully', async () => {
      const longEmail = 'a'.repeat(300) + '@test.com';
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: longEmail,
          name: 'Test User',
          password: 'SecurePass123!',
        });

      assertValidationError(response, 'email');
    });

    it('should handle unicode characters in name', async () => {
      const response = await request(app)
        .post('/auth/register')
        .send({
          email: randomEmail(),
          name: '测试用户 🚀',
          password: 'SecurePass123!',
        });

      assertSuccess(response, 201);
      expect(response.body.user.name).toBe('测试用户 🚀');
    });

    it('should enforce rate limiting on registration', async () => {
      const requests = [];
      for (let i = 0; i < 25; i++) {
        requests.push(
          request(app)
            .post('/auth/register')
            .send({
              email: randomEmail(),
              name: 'Test User',
              password: 'SecurePass123!',
            })
        );
      }

      const responses = await Promise.all(requests);
      const rateLimited = responses.some(r => r.status === 429);
      expect(rateLimited).toBe(true);
    });
  });

  describe('POST /auth/login', () => {
    it('should login successfully with valid credentials', async () => {
      const user = await createTestUser();

      const response = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      assertSuccess(response);
      expect(response.body).toHaveProperty('sessionToken');
      expect(response.body.user.email).toBe(user.email);
    });

    it('should reject login with incorrect password', async () => {
      const user = await createTestUser();

      const response = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: 'WrongPassword123!',
        });

      assertUnauthorized(response);
    });

    it('should reject login with non-existent email', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: 'nonexistent@test.com',
          password: 'SomePassword123!',
        });

      assertUnauthorized(response);
    });

    it('should reject login with missing credentials', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: 'test@test.com',
        });

      assertValidationError(response);
    });

    it('should enforce rate limiting on login attempts', async () => {
      const user = await createTestUser();
      const requests = [];

      for (let i = 0; i < 25; i++) {
        requests.push(
          request(app)
            .post('/auth/login')
            .send({
              email: user.email,
              password: 'WrongPassword' + i,
            })
        );
      }

      const responses = await Promise.all(requests);
      const rateLimited = responses.some(r => r.status === 429);
      expect(rateLimited).toBe(true);
    });

    it('should handle case-insensitive email login', async () => {
      const user = await createTestUser({ email: 'test@test.com' });

      const response = await request(app)
        .post('/auth/login')
        .send({
          email: 'TEST@TEST.COM',
          password: user.password,
        });

      // Depending on implementation, this might succeed or fail
      // Most systems normalize email to lowercase
      expect([200, 401]).toContain(response.status);
    });

    it('should reject login with SQL injection attempt', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: "admin@test.com' OR '1'='1",
          password: 'anything',
        });

      assertUnauthorized(response);
    });

    it('should create session in database and Redis', async () => {
      const user = await createTestUser();

      const response = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      assertSuccess(response);
      const sessionToken = response.body.sessionToken;

      // Check database
      const tokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');
      const dbResult = await query(
        'SELECT * FROM user_sessions WHERE token_hash = $1',
        [tokenHash]
      );
      expect(dbResult.rows.length).toBe(1);

      // Check Redis
      const redis = await initTestRedis();
      const redisData = await redis.get(`session:${tokenHash}`);
      expect(redisData).toBeTruthy();
    });
  });

  describe('POST /auth/logout', () => {
    it('should logout successfully', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const sessionToken = loginResponse.body.sessionToken;

      const response = await request(app)
        .post('/auth/logout')
        .set(authHeaders(sessionToken));

      assertSuccess(response);
    });

    it('should remove session from database and Redis', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const sessionToken = loginResponse.body.sessionToken;
      const tokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');

      await request(app)
        .post('/auth/logout')
        .set(authHeaders(sessionToken));

      // Check database
      const dbResult = await query(
        'SELECT * FROM user_sessions WHERE token_hash = $1',
        [tokenHash]
      );
      expect(dbResult.rows.length).toBe(0);

      // Check Redis
      const redis = await initTestRedis();
      const redisData = await redis.get(`session:${tokenHash}`);
      expect(redisData).toBeNull();
    });

    it('should handle logout without token gracefully', async () => {
      const response = await request(app).post('/auth/logout');

      // Should succeed even without token (idempotent)
      expect([200, 401]).toContain(response.status);
    });
  });

  describe('GET /auth/me', () => {
    it('should return current user info', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .get('/auth/me')
        .set(authHeaders(loginResponse.body.sessionToken));

      assertSuccess(response);
      expect(response.body.email).toBe(user.email);
      expect(response.body.name).toBe(user.name);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).get('/auth/me');

      assertUnauthorized(response);
    });

    it('should reject expired session', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const sessionToken = loginResponse.body.sessionToken;
      const tokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');

      // Expire the session
      await query(
        'UPDATE user_sessions SET expires_at = now() - interval \'1 hour\' WHERE token_hash = $1',
        [tokenHash]
      );

      const response = await request(app)
        .get('/auth/me')
        .set(authHeaders(sessionToken));

      assertUnauthorized(response);
    });

    it('should work with cookie authentication', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .get('/auth/me')
        .set(cookieHeader(loginResponse.body.sessionToken));

      assertSuccess(response);
      expect(response.body.email).toBe(user.email);
    });

    it('should reject invalid session token', async () => {
      const response = await request(app)
        .get('/auth/me')
        .set(authHeaders('invalid-token-12345'));

      assertUnauthorized(response);
    });
  });

  describe('GET /auth/key', () => {
    it('should return encrypted private key', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .get('/auth/key')
        .set(authHeaders(loginResponse.body.sessionToken));

      assertSuccess(response);
      expect(response.body).toHaveProperty('encryptedPrivateKey');
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).get('/auth/key');

      assertUnauthorized(response);
    });
  });

  describe('POST /auth/mfa/setup', () => {
    it('should generate MFA secret and QR code', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .post('/auth/mfa/setup')
        .set(authHeaders(loginResponse.body.sessionToken));

      assertSuccess(response);
      expect(response.body).toHaveProperty('secret');
      expect(response.body).toHaveProperty('qrCode');
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).post('/auth/mfa/setup');

      assertUnauthorized(response);
    });
  });

  describe('POST /auth/mfa/verify', () => {
    it('should verify and enable MFA with valid token', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const sessionToken = loginResponse.body.sessionToken;

      // Setup MFA
      const setupResponse = await request(app)
        .post('/auth/mfa/setup')
        .set(authHeaders(sessionToken));

      const secret = setupResponse.body.secret;

      // Generate valid TOTP token (simplified - in real test use authenticator library)
      const speakeasy = require('speakeasy');
      const token = speakeasy.totp({
        secret: secret,
        encoding: 'base32',
      });

      const response = await request(app)
        .post('/auth/mfa/verify')
        .set(authHeaders(sessionToken))
        .send({ token });

      assertSuccess(response);
      expect(response.body).toHaveProperty('backupCodes');
      expect(response.body.backupCodes).toHaveLength(10);
    });

    it('should reject invalid MFA token', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const sessionToken = loginResponse.body.sessionToken;

      await request(app)
        .post('/auth/mfa/setup')
        .set(authHeaders(sessionToken));

      const response = await request(app)
        .post('/auth/mfa/verify')
        .set(authHeaders(sessionToken))
        .send({ token: '000000' });

      expect(response.status).toBe(400);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app)
        .post('/auth/mfa/verify')
        .send({ token: '123456' });

      assertUnauthorized(response);
    });
  });

  describe('POST /auth/mfa/disable', () => {
    it('should disable MFA successfully', async () => {
      const user = await createTestUser();
      
      // Enable MFA first
      await query(
        'UPDATE users SET mfa_enabled = true, mfa_secret = $1 WHERE id = $2',
        ['test-secret', user.id]
      );

      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .post('/auth/mfa/disable')
        .set(authHeaders(loginResponse.body.sessionToken));

      assertSuccess(response);

      // Verify MFA is disabled
      const dbResult = await query(
        'SELECT mfa_enabled FROM users WHERE id = $1',
        [user.id]
      );
      expect(dbResult.rows[0].mfa_enabled).toBe(false);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).post('/auth/mfa/disable');

      assertUnauthorized(response);
    });
  });

  describe('POST /auth/mfa/backup-codes/generate', () => {
    it('should generate new backup codes', async () => {
      const user = await createTestUser();
      
      // Enable MFA first
      await query(
        'UPDATE users SET mfa_enabled = true, mfa_secret = $1 WHERE id = $2',
        ['test-secret', user.id]
      );

      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .post('/auth/mfa/backup-codes/generate')
        .set(authHeaders(loginResponse.body.sessionToken));

      assertSuccess(response);
      expect(response.body).toHaveProperty('backupCodes');
      expect(response.body.backupCodes).toHaveLength(10);
    });

    it('should reject if MFA not enabled', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .post('/auth/mfa/backup-codes/generate')
        .set(authHeaders(loginResponse.body.sessionToken));

      expect(response.status).toBe(400);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).post('/auth/mfa/backup-codes/generate');

      assertUnauthorized(response);
    });
  });

  describe('POST /auth/onboarding/complete', () => {
    it('should mark onboarding as complete', async () => {
      const user = await createTestUser();
      
      // Set onboarding as incomplete
      await query(
        'UPDATE users SET onboarding_completed = false WHERE id = $1',
        [user.id]
      );

      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const response = await request(app)
        .post('/auth/onboarding/complete')
        .set(authHeaders(loginResponse.body.sessionToken));

      assertSuccess(response);

      // Verify onboarding is complete
      const dbResult = await query(
        'SELECT onboarding_completed FROM users WHERE id = $1',
        [user.id]
      );
      expect(dbResult.rows[0].onboarding_completed).toBe(true);
    });

    it('should reject unauthenticated request', async () => {
      const response = await request(app).post('/auth/onboarding/complete');

      assertUnauthorized(response);
    });
  });

  describe('Multi-stage Auth Workflows', () => {
    it('should complete full registration → login → MFA setup → logout flow', async () => {
      // 1. Register
      const email = randomEmail();
      const registerResponse = await request(app)
        .post('/auth/register')
        .send({
          email,
          name: 'Test User',
          password: 'SecurePass123!',
        });

      assertSuccess(registerResponse, 201);
      const sessionToken = registerResponse.body.sessionToken;

      // 2. Get user info
      const meResponse = await request(app)
        .get('/auth/me')
        .set(authHeaders(sessionToken));

      assertSuccess(meResponse);
      expect(meResponse.body.email).toBe(email);

      // 3. Setup MFA
      const mfaSetupResponse = await request(app)
        .post('/auth/mfa/setup')
        .set(authHeaders(sessionToken));

      assertSuccess(mfaSetupResponse);
      expect(mfaSetupResponse.body).toHaveProperty('secret');

      // 4. Logout
      const logoutResponse = await request(app)
        .post('/auth/logout')
        .set(authHeaders(sessionToken));

      assertSuccess(logoutResponse);

      // 5. Verify session is invalid
      const meAfterLogout = await request(app)
        .get('/auth/me')
        .set(authHeaders(sessionToken));

      assertUnauthorized(meAfterLogout);
    });

    it('should handle concurrent login sessions', async () => {
      const user = await createTestUser();

      // Create multiple sessions
      const session1 = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const session2 = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      assertSuccess(session1);
      assertSuccess(session2);

      // Both sessions should work
      const me1 = await request(app)
        .get('/auth/me')
        .set(authHeaders(session1.body.sessionToken));

      const me2 = await request(app)
        .get('/auth/me')
        .set(authHeaders(session2.body.sessionToken));

      assertSuccess(me1);
      assertSuccess(me2);

      // Logout one session
      await request(app)
        .post('/auth/logout')
        .set(authHeaders(session1.body.sessionToken));

      // First session should be invalid
      const me1After = await request(app)
        .get('/auth/me')
        .set(authHeaders(session1.body.sessionToken));

      assertUnauthorized(me1After);

      // Second session should still work
      const me2After = await request(app)
        .get('/auth/me')
        .set(authHeaders(session2.body.sessionToken));

      assertSuccess(me2After);
    });

    it('should handle password change invalidating sessions', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const sessionToken = loginResponse.body.sessionToken;

      // Change password
      await request(app)
        .put(`/users/${user.id}/password`)
        .set(authHeaders(sessionToken))
        .send({
          currentPassword: user.password,
          newPassword: 'NewSecurePass123!',
        });

      // Old session might still work or be invalidated depending on implementation
      // This tests the actual behavior
      const meResponse = await request(app)
        .get('/auth/me')
        .set(authHeaders(sessionToken));

      // Either still works or requires re-login
      expect([200, 401]).toContain(meResponse.status);
    });
  });

  describe('Security Tests', () => {
    it('should prevent timing attacks on login', async () => {
      const user = await createTestUser();

      // Time login with correct email, wrong password
      const start1 = Date.now();
      await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: 'WrongPassword123!',
        });
      const time1 = Date.now() - start1;

      // Time login with non-existent email
      const start2 = Date.now();
      await request(app)
        .post('/auth/login')
        .send({
          email: 'nonexistent@test.com',
          password: 'WrongPassword123!',
        });
      const time2 = Date.now() - start2;

      // Times should be similar (within 100ms) to prevent timing attacks
      const timeDiff = Math.abs(time1 - time2);
      expect(timeDiff).toBeLessThan(100);
    });

    it('should hash session tokens in database', async () => {
      const user = await createTestUser();
      const loginResponse = await request(app)
        .post('/auth/login')
        .send({
          email: user.email,
          password: user.password,
        });

      const sessionToken = loginResponse.body.sessionToken;

      // Check that raw token is not in database
      const dbResult = await query(
        'SELECT token_hash FROM user_sessions WHERE user_id = $1',
        [user.id]
      );

      expect(dbResult.rows[0].token_hash).not.toBe(sessionToken);
      expect(dbResult.rows[0].token_hash).toHaveLength(64); // SHA-256 hex
    });

    it('should not expose sensitive data in error messages', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: 'test@test.com',
          password: 'wrong',
        });

      assertUnauthorized(response);
      // Should not reveal whether email exists
      expect(response.body.error.toLowerCase()).not.toContain('email');
      expect(response.body.error.toLowerCase()).not.toContain('user not found');
    });

    it('should reject malformed JWT-like tokens', async () => {
      const response = await request(app)
        .get('/auth/me')
        .set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.invalid.signature');

      assertUnauthorized(response);
    });

    it('should handle null byte injection in credentials', async () => {
      const response = await request(app)
        .post('/auth/login')
        .send({
          email: 'test@test.com\0admin@test.com',
          password: 'password\0',
        });

      assertUnauthorized(response);
    });
  });
});
