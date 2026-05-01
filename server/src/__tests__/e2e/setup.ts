import { Pool } from 'pg';
import { createClient } from 'redis';
import crypto from 'crypto';

// Test database configuration
export const testDbConfig = {
  host: process.env.TEST_DB_HOST || 'localhost',
  port: parseInt(process.env.TEST_DB_PORT || '5432'),
  database: process.env.TEST_DB_NAME || 'denv',
  user: process.env.TEST_DB_USER || 'denv',
  password: process.env.TEST_DB_PASSWORD || 'REDACTED_DB_PASSWORD',
};

// Test Redis configuration
export const testRedisConfig = {
  url: process.env.TEST_REDIS_URL || 'redis://:REDACTED_REDIS_PASSWORD@localhost:6379',
};

let testPool: Pool | null = null;
let testRedis: any = null;

// Initialize test database connection
export async function initTestDb() {
  if (!testPool) {
    testPool = new Pool(testDbConfig);
  }
  return testPool;
}

// Initialize test Redis connection
export async function initTestRedis() {
  if (!testRedis) {
    testRedis = createClient({ url: testRedisConfig.url });
    await testRedis.connect();
  }
  return testRedis;
}

// Clean up test database
export async function cleanupTestDb() {
  const pool = await initTestDb();
  
  // Delete in correct order to respect foreign key constraints
  await pool.query('DELETE FROM secret_access_logs');
  await pool.query('DELETE FROM secret_versions');
  // await pool.query('DELETE FROM secret_key_grants');
  await pool.query('DELETE FROM secrets');
  await pool.query('DELETE FROM secret_templates');
  await pool.query('DELETE FROM secret_access_requests');
  await pool.query('DELETE FROM user_sessions');
  // await pool.query('DELETE FROM session_logs');
  await pool.query('DELETE FROM email_logs');
  await pool.query('DELETE FROM audit_logs');
  await pool.query('DELETE FROM webhooks');
  // await pool.query('DELETE FROM ip_allowlist');
  await pool.query('DELETE FROM access_presets');
  await pool.query('DELETE FROM project_members');
  await pool.query('DELETE FROM projects');
  await pool.query('DELETE FROM organization_members');
  await pool.query('DELETE FROM organizations');
  await pool.query('DELETE FROM user_assets');
  await pool.query('DELETE FROM users WHERE email LIKE \'%@test.com\'');
}

// Clean up test Redis
export async function cleanupTestRedis() {
  const redis = await initTestRedis();
  await redis.flushDb();
}

// Close test connections
export async function closeTestConnections() {
  if (testPool) {
    await testPool.end();
    testPool = null;
  }
  if (testRedis) {
    await testRedis.quit();
    testRedis = null;
  }
}

// Test user factory
export interface TestUser {
  id: string;
  email: string;
  name: string;
  password: string;
  passwordHash: string;
  publicKey: string;
  privateKey: string;
  encryptedPrivateKey: string;
  isPlatformAdmin: boolean;
  sessionToken?: string;
}

export async function createTestUser(overrides: Partial<TestUser> = {}): Promise<TestUser> {
  const pool = await initTestDb();
  const bcrypt = require('bcryptjs');
  const { generateKeyPairSync } = require('crypto');
  
  const email = overrides.email || `test-${crypto.randomBytes(8).toString('hex')}@test.com`;
  const password = overrides.password || 'TestPassword123!';
  const passwordHash = await bcrypt.hash(password, 10);
  const isPlatformAdmin = overrides.isPlatformAdmin || false;
  
  // Generate RSA key pair
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  
  // Encrypt private key (simplified for testing)
  const encryptedPrivateKey = JSON.stringify({
    iv: crypto.randomBytes(12).toString('hex'),
    content: Buffer.from(privateKey).toString('base64'),
    tag: crypto.randomBytes(16).toString('hex'),
    salt: crypto.randomBytes(16).toString('hex'),
  });
  
  const result = await pool.query(
    `INSERT INTO users (email, name, password_hash, public_key, encrypted_private_key, is_platform_admin, onboarding_completed)
     VALUES ($1, $2, $3, $4, $5, $6, true)
     RETURNING id, email, name, is_platform_admin`,
    [email, overrides.name || 'Test User', passwordHash, publicKey, encryptedPrivateKey, isPlatformAdmin]
  );
  
  return {
    id: result.rows[0].id,
    email: result.rows[0].email,
    name: result.rows[0].name,
    password,
    passwordHash,
    publicKey,
    privateKey,
    encryptedPrivateKey,
    isPlatformAdmin: result.rows[0].is_platform_admin,
  };
}

// Test organization factory
export interface TestOrganization {
  id: string;
  name: string;
  createdById: string;
}

export async function createTestOrganization(createdById: string, name?: string): Promise<TestOrganization> {
  const pool = await initTestDb();
  
  const orgName = name || `Test Org ${crypto.randomBytes(4).toString('hex')}`;
  
  const result = await pool.query(
    `INSERT INTO organizations (name, created_by)
     VALUES ($1, $2)
     RETURNING id, name, created_by`,
    [orgName, createdById]
  );
  
  // Add owner as member
  await pool.query(
    `INSERT INTO organization_members (org_id, user_id, role)
     VALUES ($1, $2, 'owner')`,
    [result.rows[0].id, createdById]
  );
  
  return {
    id: result.rows[0].id,
    name: result.rows[0].name,
    createdById: result.rows[0].created_by,
  };
}

// Test project factory
export interface TestProject {
  id: string;
  name: string;
  projectKey: string;
  orgId: string;
  encryptedProjectKey: string;
}

export async function createTestProject(orgId: string, creatorId: string, name?: string): Promise<TestProject> {
  const pool = await initTestDb();
  
  const projectName = name || `Test Project ${crypto.randomBytes(4).toString('hex')}`;
  const projectKey = crypto.randomBytes(32).toString('hex');
  
  // Get creator's public key
  const userResult = await pool.query('SELECT public_key FROM users WHERE id = $1', [creatorId]);
  const publicKey = userResult.rows[0].public_key;
  
  // Encrypt project key (simplified for testing)
  const encryptedProjectKey = Buffer.from(projectKey).toString('base64');
  
  const result = await pool.query(
    `INSERT INTO projects (name, project_key, org_id)
     VALUES ($1, $2, $3)
     RETURNING id, name, project_key, org_id`,
    [projectName, projectKey, orgId]
  );
  
  // Add creator as member
  await pool.query(
    `INSERT INTO project_members (project_id, user_id, encrypted_project_key, environments)
     VALUES ($1, $2, $3, $4)`,
    [result.rows[0].id, creatorId, encryptedProjectKey, ['dev', 'staging', 'prod']]
  );
  
  return {
    id: result.rows[0].id,
    name: result.rows[0].name,
    projectKey: result.rows[0].project_key,
    orgId: result.rows[0].org_id,
    encryptedProjectKey,
  };
}

// Create session for user
export async function createTestSession(userId: string): Promise<string> {
  const pool = await initTestDb();
  const redis = await initTestRedis();
  
  const sessionToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  
  // Get user details
  const userResult = await pool.query(
    'SELECT email, name, is_platform_admin FROM users WHERE id = $1',
    [userId]
  );
  const user = userResult.rows[0];
  
  // Store in database
  await pool.query(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, tokenHash, expiresAt, '127.0.0.1', 'test-agent']
  );
  
  // Store in Redis
  const sessionData = {
    userId,
    email: user.email,
    name: user.name,
    is_platform_admin: user.is_platform_admin,
    expiresAt: expiresAt.toISOString(),
  };
  await redis.setEx(`session:${tokenHash}`, 86400, JSON.stringify(sessionData));
  
  return sessionToken;
}

// Helper to generate auth headers
export function authHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
  };
}

// Helper to generate cookie header
export function cookieHeader(token: string) {
  return {
    Cookie: `denv_session=${token}`,
  };
}

// Wait helper for async operations
export function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Generate random email
export function randomEmail(): string {
  return `test-${crypto.randomBytes(8).toString('hex')}@test.com`;
}

// Generate random string
export function randomString(length: number = 16): string {
  return crypto.randomBytes(length).toString('hex');
}

// Assert response structure
export function assertValidationError(response: any, field?: string) {
  expect(response.status).toBe(400);
  expect(response.body).toHaveProperty('error');
  if (field) {
    expect(response.body.error.toLowerCase()).toContain(field.toLowerCase());
  }
}

export function assertUnauthorized(response: any) {
  expect(response.status).toBe(401);
  expect(response.body).toHaveProperty('error');
}

export function assertForbidden(response: any) {
  expect(response.status).toBe(403);
  expect(response.body).toHaveProperty('error');
}

export function assertNotFound(response: any) {
  expect(response.status).toBe(404);
  expect(response.body).toHaveProperty('error');
}

export function assertSuccess(response: any, expectedStatus: number = 200) {
  expect(response.status).toBe(expectedStatus);
}

export function assertRateLimited(response: any) {
  expect(response.status).toBe(429);
  expect(response.body).toHaveProperty('error');
  expect(response.body.code).toBe('RATE_LIMIT_EXCEEDED');
}
