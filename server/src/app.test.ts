/**
 * HIGH-03 FIX: Complete rewrite of the integration test suite.
 *
 * The previous suite tested a completely different API shape and schema:
 *   - Used /secrets?projectId=... (now /projects/:projectId/secrets)
 *   - Referenced non-existent tables: secret_user_access, scoped secrets
 *   - Referenced wrong column names: organization_id (now org_id)
 *   - Stub responses didn't match actual query patterns
 *
 * This rewrite tests the CURRENT server API with the CURRENT schema.
 */
import { afterEach, describe, expect, test } from "bun:test";
import crypto from "crypto";
import type { AddressInfo } from "net";
import app from "./app";
import pool from "./db/db";
import { hashSessionToken } from "./db/db";

// ── Types & helpers ──────────────────────────────────────────────────────────

type QueryHandler = (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number }>;

const openServers: Array<{ close: () => void }> = [];

afterEach(() => {
  while (openServers.length > 0) {
    openServers.pop()?.close();
  }
});

async function withStubbedQuery<T>(handler: QueryHandler, run: () => Promise<T>): Promise<T> {
  const originalQuery = pool.query.bind(pool);
  const originalConnect = pool.connect.bind(pool);
  pool.query = ((sql: string, params?: unknown[]) => handler(sql, params)) as typeof pool.query;
  pool.connect = (async () => ({
    query: (sql: string, params?: unknown[]) => {
      const normalized = sql.trim().toUpperCase();
      if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") {
        return { rows: [], rowCount: 0 } as any;
      }
      return handler(sql, params) as any;
    },
    release: () => {},
  })) as typeof pool.connect;
  try {
    return await run();
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
  }
}

async function startServer() {
  const server = app.listen(0);
  openServers.push(server);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

/**
 * Build a stub query handler that:
 *  1. Validates the test session token (via token_hash lookup in user_sessions)
 *  2. Returns the test user from users table
 *  3. Delegates all other queries to the provided handler
 */
function buildAuthAwareHandler(
  testToken: string,
  user: {
    id: string;
    email: string;
    name: string;
    is_platform_admin: boolean;
  },
  inner: QueryHandler,
): QueryHandler {
  const tokenHash = hashSessionToken(testToken);
  const futureDate = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString();

  return async (sql: string, params?: unknown[]) => {
    // Session lookup (sessionManager.loadSessionFromDb)
    if (sql.includes("FROM user_sessions") && sql.includes("token_hash = $1")) {
      if (params?.[0] === tokenHash) {
        return {
          rows: [{
            user_id: user.id,
            email: user.email,
            name: user.name,
            is_platform_admin: user.is_platform_admin,
            expires_at: futureDate,
          }],
        };
      }
      return { rows: [] };
    }

    // Optional: user lookup in some middleware paths
    if (sql.includes("FROM users WHERE id = $1") && params?.[0] === user.id) {
      return {
        rows: [{ ...user, public_key: null, encrypted_private_key: null }],
      };
    }

    // Default to an empty IP allowlist unless a test explicitly overrides it.
    if (sql.includes("FROM project_ip_allowlist") && sql.includes("COUNT(*) as count")) {
      return { rows: [{ count: "0" }], rowCount: 1 };
    }

    return inner(sql, params);
  };
}

// ── Test fixture data ────────────────────────────────────────────────────────

const TEST_TOKEN = "test-integration-token-32bytes-abc";
const ADMIN_TEST_TOKEN = "test-admin-token-32bytes-xyz";

const regularUser = {
  id: "user-regular-1",
  email: "dev@example.com",
  name: "Dev User",
  is_platform_admin: false,
};

const adminUser = {
  id: "user-admin-1",
  email: "admin@example.com",
  name: "Admin User",
  is_platform_admin: true,
};

// ── Tests ────────────────────────────────────────────────────────────────────

describe("listSecrets — E2EE enforcement", () => {
  test("returns encrypted blobs with null value — never plaintext", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql, params) => {
        // project membership + env access check
        if (sql.includes("FROM projects p") && sql.includes("JOIN project_members")) {
          return {
            rows: [{
              id: "proj-1",
              created_by: "user-admin-1",
              environments: ["dev", "staging"],
            }],
          };
        }
        // secret rows cache miss → DB load
        if (sql.includes("FROM secrets") && sql.includes("WHERE project_id = $1 AND environment = $2")) {
          return {
            rows: [{
              id: 101,
              project_id: "proj-1",
              user_id: null,
              type: "env",
              key: "DB_PASSWORD",
              encrypted_value: { iv: "aabbcc", content: "ddeeff", tag: "001122" },
              metadata: {},
              can_view: true,
              created_by: "user-admin-1",
              created_at: new Date(),
              updated_at: new Date(),
            }],
          };
        }
        // secret_grants lookup for the user
        if (sql.includes("FROM secret_grants") && sql.includes("user_id = $2")) {
          return {
            rows: [{
              secret_id: 101,
              encrypted_secret_key: "rsa-encrypted-key-for-user",
              can_write: false,
            }],
          };
        }
        // last_active_at update (fire-and-forget, safe to return empty)
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [], rowCount: 1 };
        }
        // audit log insert
        if (sql.includes("INSERT INTO audit_logs")) {
          return { rows: [], rowCount: 1 };
        }
        // secret cache set → we don't need to do anything for Redis in tests
        return { rows: [] };
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets?env=dev`, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
    );

    expect(response.status).toBe(200);
    const json = await response.json() as any;

    // E2EE contract: value must ALWAYS be null from the server
    expect(json.secrets).toBeArray();
    for (const secret of json.secrets) {
      expect(secret.value).toBeNull();
    }

    // Must return the encrypted blob and the per-user key grant
    const s = json.secrets.find((x: any) => x.key === "DB_PASSWORD");
    expect(s).toBeDefined();
    expect(s.encryptedValue).toMatchObject({ iv: "aabbcc", content: "ddeeff", tag: "001122" });
    expect(s.encryptedSecretKey).toBe("rsa-encrypted-key-for-user");
    expect(s.hasSecretGrants).toBe(true);
    expect(s.canWrite).toBe(false);
  });

  test("rejects invalid environment values before any DB work", async () => {
    const baseUrl = await startServer();
    let dbCallCount = 0;

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        // Count all DB calls AFTER auth passes
        dbCallCount++;
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets?env=production`, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
    );

    expect(response.status).toBe(400);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/invalid environment/i);
    // No business logic queries should have run
    expect(dbCallCount).toBe(0);
  });

  test("returns 403 when user is not a project member", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        if (sql.includes("FROM projects p") && sql.includes("JOIN project_members")) {
          return { rows: [] }; // user not a member
        }
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [] };
        }
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-99/secrets?env=dev`, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
    );

    expect(response.status).toBe(403);
  });

  test("returns 403 when user lacks access to the requested environment", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        if (sql.includes("FROM projects p") && sql.includes("JOIN project_members")) {
          // User only has dev access — not prod
          return {
            rows: [{ id: "proj-1", created_by: "user-admin-1", environments: ["dev"] }],
          };
        }
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [] };
        }
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets?env=prod`, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
    );

    expect(response.status).toBe(403);
  });

  test("returns 401 when no auth token is provided", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () => fetch(`${baseUrl}/projects/proj-1/secrets?env=dev`),
    );

    expect(response.status).toBe(401);
  });
});

describe("upsertSecret — atomicity and grant validation", () => {
  test("returns 403 when user writes to an environment they lack access to", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        if (sql.includes("FROM projects p") && sql.includes("JOIN project_members")) {
          return {
            rows: [{ id: "proj-1", created_by: "user-admin-1", environments: ["dev"] }],
          };
        }
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [] };
        }
        // getProjectWithAccess for 'prod' env → user has only 'dev' → should 403
        return { rows: [] };
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            environment: "prod",
            key: "DB_PASSWORD",
            encryptedValue: {
              iv: "00112233445566778899aabb",
              content: "00112233445566778899aabbccddeeff",
              tag: "00112233445566778899aabbccddeeff",
            },
            secretKeyGrants: [],
          }),
        }),
    );

    expect(response.status).toBe(403);
  });

  test("rejects invalid key format (special characters)", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        if (sql.includes("FROM projects p")) {
          return {
            rows: [{ id: "proj-1", created_by: "user-admin-1", environments: ["dev"] }],
          };
        }
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [] };
        }
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            environment: "dev",
            key: "DB;PASSWORD=../evil", // injection attempt
            encryptedValue: { iv: "aa", content: "bb", tag: "cc" },
          }),
        }),
    );

    expect(response.status).toBe(400);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/key may only contain/i);
  });

  test("rejects invalid environment in body", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async () => ({ rows: [] })),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            environment: "qa",
            key: "DB_PASSWORD",
            encryptedValue: { iv: "aa", content: "bb", tag: "cc" },
          }),
        }),
    );

    expect(response.status).toBe(400);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/invalid environment/i);
  });
});

describe("updateSecretVisibility — owner-only enforcement", () => {
  test("returns 403 when non-owner member attempts to change visibility", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        // Secret lookup
        if (sql.includes("SELECT environment FROM secrets WHERE id = $1 AND project_id = $2")) {
          return { rows: [{ environment: "dev" }] };
        }
        // Project membership check passes (user is a member)
        if (sql.includes("FROM projects p") && sql.includes("JOIN project_members")) {
          return {
            rows: [{ id: "proj-1", created_by: "user-admin-1", environments: ["dev"] }],
          };
        }
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [] };
        }
        // Ownership check — user is NOT the project owner
        if (sql.includes("SELECT created_by FROM projects WHERE id = $1")) {
          return { rows: [{ created_by: "user-admin-1" }] }; // different user
        }
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/secret-101/visibility`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ can_view: false }),
        }),
    );

    expect(response.status).toBe(403);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/only project owners/i);
  });

  test("returns 400 for non-boolean can_view value", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async () => ({ rows: [] })),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/secret-101/visibility`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ can_view: "true" }), // string, not boolean
        }),
    );

    expect(response.status).toBe(400);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/must be a boolean/i);
  });

  test("allows platform admin to update visibility regardless of project ownership", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(ADMIN_TEST_TOKEN, adminUser, async (sql) => {
        // Admin bypasses membership check — direct project lookup
        if (sql.includes("SELECT id, created_by FROM projects WHERE id = $1")) {
          return { rows: [{ id: "proj-1", created_by: "user-admin-1" }] };
        }
        if (sql.includes("SELECT environment FROM secrets WHERE id = $1 AND project_id = $2")) {
          return { rows: [{ environment: "dev" }] };
        }
        if (sql.includes("UPDATE secrets SET can_view = $1")) {
          return { rows: [{ key: "DB_PASSWORD", environment: "dev" }], rowCount: 1 };
        }
        if (sql.includes("INSERT INTO audit_logs")) {
          return { rows: [], rowCount: 1 };
        }
        return { rows: [] };
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/secret-101/visibility`, {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${ADMIN_TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ can_view: false }),
        }),
    );

    expect(response.status).toBe(200);
    const json = await response.json() as { success: boolean };
    expect(json.success).toBe(true);
  });
});

describe("deleteSecret — ownership enforcement", () => {
  test("returns 403 when regular member tries to delete a shared secret", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        if (sql.includes("SELECT environment, branch, user_id, created_by FROM secrets")) {
          return {
            rows: [{ environment: "dev", user_id: null, created_by: "user-admin-1" }], // shared secret
          };
        }
        if (sql.includes("FROM projects p") && sql.includes("JOIN project_members")) {
          return {
            rows: [{ id: "proj-1", created_by: "user-admin-1", environments: ["dev"] }],
          };
        }
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [] };
        }
        if (sql.includes("SELECT created_by FROM projects WHERE id = $1")) {
          return { rows: [{ created_by: "user-admin-1" }] }; // regular user is NOT owner
        }
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/secret-101`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
    );

    expect(response.status).toBe(403);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/only project owners/i);
  });

  test("allows member to delete their own personal secret", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        if (sql.includes("SELECT environment, branch, user_id, created_by FROM secrets")) {
          return {
            rows: [{
              environment: "dev",
              user_id: regularUser.id, // personal secret owned by this user
              created_by: regularUser.id,
            }],
          };
        }
        if (sql.includes("FROM projects p") && sql.includes("JOIN project_members")) {
          return {
            rows: [{ id: "proj-1", created_by: "user-admin-1", environments: ["dev"] }],
          };
        }
        if (sql.includes("UPDATE project_members SET last_active_at")) {
          return { rows: [] };
        }
        if (sql.includes("SELECT created_by FROM projects WHERE id = $1")) {
          return { rows: [{ created_by: "user-admin-1" }] }; // not the project owner
        }
        if (sql.includes("DELETE FROM secrets WHERE id = $1 AND project_id = $2 AND user_id = $3")) {
          return {
            rows: [{ key: "MY_PERSONAL_KEY", environment: "dev" }],
            rowCount: 1,
          };
        }
        if (sql.includes("INSERT INTO audit_logs")) {
          return { rows: [], rowCount: 1 };
        }
        return { rows: [] };
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/secret-201`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        }),
    );

    expect(response.status).toBe(200);
    const json = await response.json() as { success: boolean };
    expect(json.success).toBe(true);
  });
});

describe("syncSecrets — owner-only and env isolation", () => {
  test("returns 403 when non-owner member attempts env sync", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async (sql) => {
        if (sql.includes("SELECT created_by FROM projects WHERE id = $1")) {
          return { rows: [{ created_by: "user-admin-1" }] }; // not this user
        }
        throw new Error(`Unexpected query: ${sql}`);
      }),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/sync`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ fromEnv: "dev", toEnv: "prod" }),
        }),
    );

    expect(response.status).toBe(403);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/only project owners/i);
  });

  test("returns 400 when fromEnv and toEnv are the same", async () => {
    const baseUrl = await startServer();

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async () => ({ rows: [] })),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/sync`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ fromEnv: "dev", toEnv: "dev" }),
        }),
    );

    expect(response.status).toBe(400);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/must be different/i);
  });
});

describe("bulkUpsertSecrets — input validation", () => {
  test("returns 400 when more than 500 secrets are submitted", async () => {
    const baseUrl = await startServer();
    const oversizedPayload = Array.from({ length: 501 }, (_, i) => ({
      key: `SECRET_${i}`,
      encryptedValue: { iv: "aa", content: "bb", tag: "cc" },
    }));

    const response = await withStubbedQuery(
      buildAuthAwareHandler(TEST_TOKEN, regularUser, async () => ({ rows: [] })),
      () =>
        fetch(`${baseUrl}/projects/proj-1/secrets/bulk`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TEST_TOKEN}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ environment: "dev", secrets: oversizedPayload }),
        }),
    );

    expect(response.status).toBe(400);
    const json = await response.json() as { error: string };
    expect(json.error).toMatch(/maximum is 100/i);
  });
});
