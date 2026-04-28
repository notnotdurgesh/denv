import crypto from 'crypto';
import type { Request, Response } from 'express';
import { query, logAudit, pool } from '../db/db';
import { notifyRestrictedAccess } from '../utils/notifier';
import logger from '../utils/logger';
import {
  getCachedSecretRows,
  setCachedSecretRows,
  invalidateSecretCache,
  type CachedSecretRow,
} from '../utils/secretCache';
import { parseCursorPagination, buildPaginatedResponse, applyCursorFilter } from '../utils/cursorPagination';

// Helper function to parse user agent for system fingerprinting
function parseUserAgent(userAgent: string | null): Record<string, string> {
  if (!userAgent) return {};

  const result: Record<string, string> = {
    browser: 'Unknown',
    os: 'Unknown',
    device: 'Unknown',
    platform: 'Unknown'
  };

  // Browser detection
  if (userAgent.includes('Chrome') && !userAgent.includes('Edg')) {
    result.browser = 'Chrome';
  } else if (userAgent.includes('Firefox')) {
    result.browser = 'Firefox';
  } else if (userAgent.includes('Safari') && !userAgent.includes('Chrome')) {
    result.browser = 'Safari';
  } else if (userAgent.includes('Edg')) {
    result.browser = 'Edge';
  } else if (userAgent.includes('Opera') || userAgent.includes('OPR')) {
    result.browser = 'Opera';
  }

  // OS detection
  if (userAgent.includes('Windows NT 10.0')) {
    result.os = 'Windows 10/11';
  } else if (userAgent.includes('Windows NT 6.3')) {
    result.os = 'Windows 8.1';
  } else if (userAgent.includes('Windows NT 6.2')) {
    result.os = 'Windows 8';
  } else if (userAgent.includes('Windows NT 6.1')) {
    result.os = 'Windows 7';
  } else if (userAgent.includes('Windows NT')) {
    result.os = 'Windows';
  } else if (userAgent.includes('Mac OS X')) {
    result.os = 'macOS';
  } else if (userAgent.includes('Linux')) {
    result.os = 'Linux';
  } else if (userAgent.includes('Android')) {
    result.os = 'Android';
  } else if (userAgent.includes('iOS')) {
    result.os = 'iOS';
  }

  // Device detection
  if (userAgent.includes('Mobile') || userAgent.includes('Android') || userAgent.includes('iPhone')) {
    result.device = 'Mobile';
  } else if (userAgent.includes('Tablet') || userAgent.includes('iPad')) {
    result.device = 'Tablet';
  } else {
    result.device = 'Desktop';
  }

  // Platform
  if (userAgent.includes('Win64') || userAgent.includes('WOW64')) {
    result.platform = 'Windows 64-bit';
  } else if (userAgent.includes('Intel Mac OS X')) {
    result.platform = 'macOS Intel';
  } else if (userAgent.includes('ARM Mac OS X')) {
    result.platform = 'macOS ARM';
  } else if (userAgent.includes('Linux x86_64')) {
    result.platform = 'Linux 64-bit';
  }

  return result;
}

// Helper function to log secret access for granular auditing with system fingerprinting
async function logSecretAccess(
  secretId: string,
  userId: string,
  accessType: 'read' | 'write' | 'delete' | 'rollback',
  req: Request,
  metadata: Record<string, any> = {}
) {
  try {
    const ipAddress = req.ip || req.socket.remoteAddress || null;
    const userAgent = req.get('user-agent') || null;
    const systemInfo = parseUserAgent(userAgent);
    
    // Enhanced metadata with system fingerprinting
    const enhancedMetadata = {
      ...metadata,
      system: systemInfo,
      raw_user_agent: userAgent,
      timestamp: new Date().toISOString(),
      request_method: req.method,
      request_path: req.path
    };
    
    await query(
      `INSERT INTO secret_access_logs (secret_id, user_id, access_type, ip_address, user_agent, metadata)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [secretId, userId, accessType, ipAddress, userAgent, enhancedMetadata]
    );
  } catch (err) {
    // Don't fail the main operation if logging fails
    logger.error({ err, secretId, userId, accessType }, 'Failed to log secret access');
  }
}

// MED-10: Canonical environment allowlist — validated at every entry point.
const VALID_ENVS = new Set(['dev', 'staging', 'prod']);

// SILENT-01 FIX: Debounce last_active_at UPDATE to prevent fire-and-forget DB writes
// on every secret read. Track (userId, projectId) → last update timestamp.
const lastActiveUpdateCache = new Map<string, number>();
const LAST_ACTIVE_DEBOUNCE_MS = 5 * 60 * 1000; // 5 minutes

function isValidHex(str: string, expectedLength?: number): boolean {
  if (typeof str !== 'string') return false;
  if (!/^[a-f0-9]+$/i.test(str)) return false;
  if (expectedLength && str.length !== expectedLength) return false;
  return true;
}

function isValidCiphertextFormat(encryptedValue: any): boolean {
  if (!encryptedValue || typeof encryptedValue !== 'object') return false;
  const v = encryptedValue as Record<string, string>;
  if (!isValidHex(v.iv as string, 24)) return false; // 12 bytes = 24 hex chars
  if (!isValidHex(v.tag as string, 32)) return false; // 16 bytes = 32 hex chars
  if (!v.content || typeof v.content !== 'string' || v.content.length < 32) return false; // minimum content size
  return true;
}

// HARD-02 FIX: Validate metadata schema to prevent injection of malformed JSON
// or unexpected structures that could cause downstream issues.
function validateMetadata(metadata: any): boolean {
  if (metadata === null || metadata === undefined) return true;
  if (typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  // Ensure all keys are strings and values are JSON-serializable primitives
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof key !== 'string') return false;
    if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean' && typeof value !== 'object') {
      return false;
    }
    // Reject nested objects deeper than 2 levels to prevent abuse
    if (typeof value === 'object' && value !== null) {
      for (const [subKey, subValue] of Object.entries(value)) {
        if (typeof subKey !== 'string') return false;
        if (typeof subValue === 'object' && subValue !== null) return false;
      }
    }
  }
  return true;
}




function normalizePositiveInteger(value: any, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.trunc(parsed);
}

function normalizeNonNegativeInteger(value: any, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.trunc(parsed);
}


// ── Access helpers ───────────────────────────────────────────────────────────

async function getProjectWithAccess(projectId: string, userId: string, role: string, env: string) {
  if (role === 'admin') {
    const r = await query('SELECT id, created_by FROM projects WHERE id = $1', [projectId]);
    return r.rows[0] ?? null;
  }

  const r = await query(
    `SELECT p.id, p.created_by, pm.environments
     FROM projects p
     JOIN project_members pm ON pm.project_id = p.id
     WHERE p.id = $1 AND pm.user_id = $2 
     AND (pm.expires_at IS NULL OR pm.expires_at > now())`,
    [projectId, userId]
  );

  if (!r.rows.length) {
    logger.warn({ projectId, userId, env }, 'Project access denied or expired');
    return null;
  }
  const row = r.rows[0];
  if (!row.environments.includes(env)) {
    logger.warn({ projectId, userId, env }, 'Access denied: Environment not in allowed list');
    return null;
  }

  // SILENT-01 FIX: Debounce last_active_at UPDATE to prevent fire-and-forget DB writes
  // on every secret read. Only update once per (userId, projectId) per 5 minutes.
  const cacheKey = `${userId}:${projectId}`;
  const now = Date.now();
  const lastUpdate = lastActiveUpdateCache.get(cacheKey) ?? 0;
  if (now - lastUpdate > LAST_ACTIVE_DEBOUNCE_MS) {
    lastActiveUpdateCache.set(cacheKey, now);
    query('UPDATE project_members SET last_active_at = now() WHERE project_id = $1 AND user_id = $2', [projectId, userId])
      .catch(err => logger.error({ err: err.message, projectId, userId }, 'Failed to update last_active_at'));
  }

  return row;
}
function sortSecretRows(rows: CachedSecretRow[]) {
  return rows.slice().sort((a, b) => {
    if (a.user_id === null && b.user_id !== null) return -1;
    if (a.user_id !== null && b.user_id === null) return 1;
    return a.key.localeCompare(b.key, undefined, { sensitivity: 'base' });
  });
}

function applyQueryFilters(rows: CachedSecretRow[], prefix?: string, search?: string) {
  const normalizedPrefix = typeof prefix === 'string' ? prefix.trim().toLowerCase() : '';
  const normalizedSearch = typeof search === 'string' ? search.trim().toLowerCase() : '';

  return rows.filter((row) => {
    if (normalizedPrefix && !row.key.toLowerCase().startsWith(normalizedPrefix)) {
      return false;
    }
    if (normalizedSearch && !row.key.toLowerCase().includes(normalizedSearch)) {
      return false;
    }
    return true;
  });
}

function paginateRows<T>(rows: T[], limit?: number, offset = 0) {
  if (limit === undefined) return rows.slice(offset);
  return rows.slice(offset, offset + limit);
}

async function loadSecretsForEnvironment(projectId: string, environment: string, branch?: string) {
  // Build cache key including branch for proper caching
  const cacheKey = branch ? `${environment}-${branch}` : environment;
  const cached = await getCachedSecretRows(projectId, cacheKey);
  if (cached) {
    return sortSecretRows(cached);
  }

  // Query secrets - branch is optional, NULL means environment-default secrets
  let sql = `
    SELECT id, project_id, user_id, environment, branch, type, key, encrypted_value, metadata, can_view, created_by, created_at, updated_at
    FROM secrets
    WHERE project_id = $1 AND environment = $2
  `;
  const params: any[] = [projectId, environment];

  // If branch is specified, match either NULL (default) or exact branch match
  if (branch) {
    sql += ` AND (branch = $3 OR branch IS NULL)`;
    params.push(branch);
  }

  const result = await query(sql, params);

  const rows = result.rows as CachedSecretRow[];
  await setCachedSecretRows(projectId, cacheKey, rows);
  return sortSecretRows(rows);
}

function getAccessibleRows(rows: CachedSecretRow[], userId: string) {
  return rows.filter((row) => row.user_id === null || row.user_id === userId);
}

function getVisibleRows(rows: CachedSecretRow[]) {
  return rows.filter((row) => row.can_view === true);
}
// ── Endpoints ────────────────────────────────────────────────────────────────

// GET /projects/:projectId/secrets?env=dev&branch=main&cursor=...&limit=50
export const listSecrets = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const env = req.query.env as string;
  const branch = req.query.branch as string | undefined;
  if (!env) return res.status(400).json({ error: 'env query param required.' });
  if (!VALID_ENVS.has(env)) return res.status(400).json({ error: `Invalid environment. Must be one of: ${[...VALID_ENVS].join(', ')}.` });

  const { cursor, limit } = parseCursorPagination(req, { maxLimit: 100, defaultLimit: 50 });

  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, env);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    const allRows = await loadSecretsForEnvironment(projectId, env, branch);
    const accessibleRows = getAccessibleRows(allRows, req.user.id);
    
    // RESTRICTED ACCESS ENFORCEMENT: 
    // can_view=false secrets are omitted entirely from the UI list unless the user is 
    // a project owner or a platform admin.
    const isProjectOwner = project.created_by === req.user.id;
    const canSeeRestricted = req.user.is_platform_admin || isProjectOwner || req.user.role === 'admin';
    
    let filteredRows = canSeeRestricted ? accessibleRows : getVisibleRows(accessibleRows);
    filteredRows = applyQueryFilters(filteredRows, req.query.prefix, req.query.search);
    
    // Apply cursor-based pagination (fetch one extra to determine hasMore)
    if (cursor) {
      filteredRows = applyCursorFilter(filteredRows, cursor);
    }
    
    // Sort by created_at DESC, id DESC for consistent cursor pagination
    filteredRows.sort((a, b) => {
      const aTime = new Date(a.created_at).getTime();
      const bTime = new Date(b.created_at).getTime();
      if (aTime !== bTime) return bTime - aTime;
      return b.id.localeCompare(a.id);
    });
    
    const pagedResult = buildPaginatedResponse(filteredRows, limit);
    const pagedRows = pagedResult.data;

    const secretIds = pagedRows.map(r => r.id);
    let grantsMap: Record<string, any> = {};
    if (secretIds.length > 0) {
      const grantsResult = await query(
        'SELECT secret_id, encrypted_secret_key, can_write FROM secret_grants WHERE secret_id = ANY($1) AND user_id = $2',
        [secretIds, req.user.id]
      );
      for (const row of grantsResult.rows) {
        grantsMap[row.secret_id] = row;
      }
    }

    const secrets = pagedRows.map((row) => {
      const grant = grantsMap[row.id];
      // CRIT-NEW-03 FIX: NEVER server-decrypt and return plaintext values from listSecrets.
      // In E2EE mode the server must not know the plaintext. The web client decrypts
      // via the browser-side crypto.ts if the user holds a grant.
      // Only expose the encrypted blob when the caller has a grant to decrypt it;
      // returning ciphertext to members who cannot decrypt it is unnecessary exposure.
      // API CONSISTENCY: All fields use camelCase for frontend compatibility.
      return {
        id: row.id,
        key: row.key,
        type: row.type,
        userId: row.user_id,
        isPersonal: !!row.user_id,
        metadata: row.metadata,
        value: null,                              // always null — decryption is client-side only
        encryptedValue: grant ? row.encrypted_value : null,
        encryptedSecretKey: grant?.encrypted_secret_key || null,
        canWrite: grant?.can_write ?? false,
        hasSecretGrants: !!grant,
        canView: row.can_view,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });

    logger.debug({ projectId, userId: req.user.id, env, limit, count: secrets.length }, 'Secrets listed');
    res.json({ secrets, ...pagedResult.pagination });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, env }, 'Failed to list secrets');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secrets
export const upsertSecret = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { environment, branch, key, value, encryptedValue, secretKeyGrants, type, metadata, can_view, isPersonal } = req.body;

  if (!environment || !key || encryptedValue === undefined) {
    return res.status(400).json({ error: 'environment, key, and encryptedValue are required. E2EE strictly required.' });
  }
  if (!VALID_ENVS.has(environment)) {
    return res.status(400).json({ error: `Invalid environment. Must be one of: ${[...VALID_ENVS].join(', ')}.` });
  }
  // Validate key format: 1-255 chars, only alphanumeric, underscore, dash, dot
  if (typeof key !== 'string' || key.length === 0 || key.length > 255) {
    return res.status(400).json({ error: 'key must be a non-empty string of at most 255 characters.' });
  }
  if (!/^[A-Za-z0-9_.\-]+$/.test(key)) {
    return res.status(400).json({ error: 'key may only contain alphanumeric characters, underscores, dashes, and dots.' });
  }
  // CRIT-03 FIX: Validate ciphertext format - must be valid AES-GCM structure
  if (!isValidCiphertextFormat(encryptedValue)) {
    return res.status(400).json({ error: 'invalid ciphertext format: encryptedValue must be { iv: hex(24), content: hex, tag: hex(32) }.' });
  }
  // HARD-02 FIX: Validate metadata schema
  if (!validateMetadata(metadata)) {
    return res.status(400).json({ error: 'metadata must be a JSON object with string keys and primitive values (max 2 levels deep).' });
  }
  if (!VALID_ENVS.has(environment)) {
    return res.status(400).json({ error: `Invalid environment. Must be one of: ${[...VALID_ENVS].join(', ')}.` });
  }
  // Validate key format: 1-255 chars, only alphanumeric, underscore, dash, dot
  if (typeof key !== 'string' || key.length === 0 || key.length > 255) {
    return res.status(400).json({ error: 'key must be a non-empty string of at most 255 characters.' });
  }
  if (!/^[A-Za-z0-9_.\.\-]+$/.test(key)) {
    return res.status(400).json({ error: 'key may only contain alphanumeric characters, underscores, dashes, and dots.' });
  }
  // HARD-02 FIX: Validate metadata schema
  if (!validateMetadata(metadata)) {
    return res.status(400).json({ error: 'metadata must be a JSON object with string keys and primitive values (max 2 levels deep).' });
  }

  // ZERO-TRUST-04 FIX: Wrap the secret upsert + grant inserts in a transaction.
  // Without this, a failed grant INSERT leaves the secret row committed but with
  // partial/missing grants — an inconsistent state where the secret is unreachable
  // by E2EE members. The transaction ensures atomicity.
  const client = await pool.connect();
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    logger.info({ projectId, userId: req.user.id, env: environment, key }, 'Upserting secret');


    const userId = isPersonal ? req.user.id : null;

    await client.query('BEGIN');

    // Check if this is an update (secret already exists)
    const existingSecret = await client.query(
      'SELECT id, encrypted_value FROM secrets WHERE project_id = $1 AND environment = $2 AND branch IS NOT DISTINCT FROM $3 AND key = $4 AND user_id = $5',
      [projectId, environment, branch || null, key, userId]
    );

    const isUpdate = existingSecret.rows.length > 0;

    const result = await client.query(
      `INSERT INTO secrets (project_id, user_id, environment, branch, type, key, encrypted_value, metadata, can_view, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (project_id, environment, branch, key, user_id) DO UPDATE SET
         encrypted_value = EXCLUDED.encrypted_value,
         metadata = COALESCE(EXCLUDED.metadata, secrets.metadata),
         can_view = EXCLUDED.can_view,
         updated_at = now()
       RETURNING id, key, type, user_id, environment, branch, metadata, can_view, created_at, updated_at`,
      // BUG-02 FIX: Do NOT call JSON.stringify() here — the pg driver auto-serializes
      // objects for JSONB columns. Manual stringify causes double-encoding.
      [projectId, userId, environment, branch || null, type || 'env', key, encryptedValue, metadata || {}, can_view ?? true, req.user.id]
    );

    const secretId = result.rows[0].id;

    // Save version history if this is an update
    if (isUpdate) {
      const versionRes = await client.query(
        'SELECT COALESCE(MAX(version_number), 0) as max_version FROM secret_versions WHERE secret_id = $1',
        [secretId]
      );
      const nextVersion = (parseInt(versionRes.rows[0].max_version, 10) || 0) + 1;

      await client.query(
        `INSERT INTO secret_versions (secret_id, version_number, encrypted_value, metadata, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [secretId, nextVersion, existingSecret.rows[0].encrypted_value, {}, req.user.id]
      );
    }

    if (secretKeyGrants && Array.isArray(secretKeyGrants) && secretKeyGrants.length > 0) {
      // SILENT-08 FIX: Delete old grants before inserting new ones.
      // Without this, users removed from the grant list retain their
      // encrypted_secret_key — they can still decrypt the secret.
      await client.query('DELETE FROM secret_grants WHERE secret_id = $1', [secretId]);

      // MED-08 FIX (upsertSecret): validate grant recipients have env-scoped access.
      const membersResult = await client.query(
        `SELECT user_id FROM project_members
         WHERE project_id = $1
           AND $2 = ANY(environments)
           AND (expires_at IS NULL OR expires_at > now())`,
        [projectId, environment],
      );
      const validMemberIds = new Set(membersResult.rows.map((r: any) => r.user_id));

      for (const grant of secretKeyGrants) {
        if (!grant.userId || !grant.encryptedSecretKey || !validMemberIds.has(grant.userId)) {
          if (grant.userId && !validMemberIds.has(grant.userId)) {
            logger.warn(
              { grantUserId: grant.userId, projectId, environment },
              'upsertSecret: Skipped grant — user does not have access to this environment',
            );
          }
          continue;
        }
        await client.query(
          `INSERT INTO secret_grants (secret_id, user_id, encrypted_secret_key, can_read, can_write)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (secret_id, user_id) DO UPDATE SET
             encrypted_secret_key = EXCLUDED.encrypted_secret_key,
             can_read = EXCLUDED.can_read,
             can_write = EXCLUDED.can_write`,
          [secretId, grant.userId, grant.encryptedSecretKey, grant.canRead ?? true, grant.canWrite ?? false]
        );
      }
    }

    await client.query('COMMIT');

    logAudit(req.user.id, projectId, 'secret_write', { env: environment, branch, type: type || 'env', personal: !!userId }, { waitForWrite: true });
    await logSecretAccess(secretId, req.user.id, 'write', req, { environment, key });
    await invalidateSecretCache(projectId, branch ? `${environment}-${branch}` : environment);
    logger.info({ userId: req.user.id, projectId, env: environment, branch }, 'Secret upserted successfully');

    // API CONSISTENCY: Map DB snake_case to camelCase for frontend
    const raw = result.rows[0];
    res.json({
      secret: {
        id: raw.id,
        key: raw.key,
        type: raw.type,
        userId: raw.user_id,
        environment: raw.environment,
        branch: raw.branch,
        metadata: raw.metadata,
        canView: raw.can_view,
        createdAt: raw.created_at,
        updatedAt: raw.updated_at,
      }
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err: err.message, projectId }, 'Secret upsert failed, transaction rolled back');
    res.status(500).json({ error: 'Internal server error.' });
  } finally {
    client.release();
  }
};

// PATCH /projects/:projectId/secrets/:secretId/visibility
export const updateSecretVisibility = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  const { can_view } = req.body;
  // Validate can_view is a strict boolean — reject strings, numbers, null, etc.
  if (typeof can_view !== 'boolean') {
    return res.status(400).json({ error: 'can_view must be a boolean (true or false).' });
  }

  try {
    const secretRes = await query('SELECT environment FROM secrets WHERE id = $1 AND project_id = $2', [secretId, projectId]);
    if (!secretRes.rows.length) return res.status(404).json({ error: 'Secret not found.' });

    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretRes.rows[0].environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    // ZERO-TRUST-05 FIX: Restrict visibility changes to project owners and admins only.
    // Any project member calling PATCH /visibility could silence (can_view=false) or
    // expose (can_view=true) any shared secret. This is a privileged operation.
    if (!req.user.is_platform_admin) {
      const ownerCheck = await query(
        'SELECT created_by FROM projects WHERE id = $1',
        [projectId],
      );
      if (!ownerCheck.rows.length || ownerCheck.rows[0].created_by !== req.user.id) {
        logger.warn({ userId: req.user.id, projectId, secretId }, 'updateSecretVisibility denied: only project owners or admins');
        return res.status(403).json({ error: 'Only project owners or admins can change secret visibility.' });
      }
    }

    const result = await query(
      'UPDATE secrets SET can_view = $1 WHERE id = $2 AND project_id = $3 RETURNING key, environment',
      [can_view, secretId, projectId]
    );
    if (result.rowCount === 0) {
      logger.warn({ secretId, projectId }, 'Visibility update failed: Not found');
      return res.status(404).json({ error: 'Secret not found.' });
    }

    const secret = result.rows[0];
    logAudit(req.user.id, projectId, 'secret_visibility_change', { env: secret.environment, can_view }, { waitForWrite: true });
    await invalidateSecretCache(projectId, secret.environment);
    logger.info({ userId: req.user.id, secretId, can_view }, 'Secret visibility updated');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, secretId }, 'Visibility update failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /projects/:projectId/secrets/:secretId
export const deleteSecret = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  try {
    const secretRes = await query(
      'SELECT environment, branch, user_id, created_by FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    if (!secretRes.rows.length) return res.status(404).json({ error: 'Secret not found.' });

    const secretRow = secretRes.rows[0];
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretRow.environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    // ZERO-TRUST-06 FIX: Shared secrets (user_id IS NULL) must only be deletable by
    // project owners and platform admins — NOT by any project member.
    // Personal secrets (user_id = requester) can be deleted by the owner.
    const isPersonalSecret = secretRow.user_id !== null;
    const isOwnerOrAdmin = req.user.is_platform_admin ||
      (await query('SELECT created_by FROM projects WHERE id = $1', [projectId]))
        .rows[0]?.created_by === req.user.id;

    let result;
    if (req.user.role === 'admin' || isOwnerOrAdmin) {
      // Admins and project owners can delete any secret
      result = await query(
        'DELETE FROM secrets WHERE id = $1 AND project_id = $2 RETURNING key, environment',
        [secretId, projectId]
      );
    } else if (isPersonalSecret && secretRow.user_id === req.user.id) {
      // Members can only delete their own personal secrets
      result = await query(
        'DELETE FROM secrets WHERE id = $1 AND project_id = $2 AND user_id = $3 RETURNING key, environment',
        [secretId, projectId, req.user.id]
      );
    } else {
      logger.warn({ userId: req.user.id, projectId, secretId }, 'Secret deletion denied: insufficient privileges');
      return res.status(403).json({ error: 'Only project owners or admins can delete shared secrets.' });
    }

    if (!result || result.rowCount === 0) {
      logger.warn({ secretId, projectId, userId: req.user.id }, 'Secret deletion failed: Not found or denied');
      return res.status(404).json({ error: 'Secret not found or access denied.' });
    }

    const secret = result.rows[0];
    logAudit(req.user.id, projectId, 'secret_delete', { env: secret.environment, branch: secret.branch }, { waitForWrite: true });
    await logSecretAccess(secretId, req.user.id, 'delete', req, { environment: secret.environment, key: secret.key });
    await invalidateSecretCache(projectId, secret.branch ? `${secret.environment}-${secret.branch}` : secret.environment);
    logger.info({ userId: req.user.id, secretId, env: secret.environment, branch: secret.branch }, 'Secret deleted');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, secretId }, 'Secret deletion failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/secrets/pull?env=dev&branch=main
export const pullSecrets = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const env = req.query.env as string;
  const branch = req.query.branch as string | undefined;
  if (!env) return res.status(400).json({ error: 'env query param required.' });
  if (!VALID_ENVS.has(env)) return res.status(400).json({ error: `Invalid environment. Must be one of: ${[...VALID_ENVS].join(', ')}.` });

  const limitValue = req.query.limit !== undefined ? normalizePositiveInteger(req.query.limit, 1000) : undefined;
  const offset = Math.max(normalizeNonNegativeInteger(req.query.offset, 0), 0);

  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, env);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    const allRows = await loadSecretsForEnvironment(projectId, env, branch);
    const accessibleRows = getAccessibleRows(allRows, req.user.id);
    const visibleRows = getVisibleRows(accessibleRows);
    const filteredRows = applyQueryFilters(visibleRows, req.query.prefix, req.query.search);
    const pagedRows = paginateRows(filteredRows, limitValue, offset);


    const secrets: Record<string, any> = {};

    const secretIds = pagedRows.map(r => r.id);
    let grantsMap: Record<string, any> = {};
    if (secretIds.length > 0) {
      const grantsResult = await query(
        'SELECT secret_id, encrypted_secret_key FROM secret_grants WHERE secret_id = ANY($1) AND user_id = $2',
        [secretIds, req.user.id]
      );
      for (const row of grantsResult.rows) grantsMap[row.secret_id] = row;
    }

    for (const row of pagedRows) {
      const grant = grantsMap[row.id];
      if (grant) {
        secrets[row.key] = {
          id: row.id,
          encryptedValue: row.encrypted_value,
          encryptedSecretKey: grant.encrypted_secret_key,
          hasSecretGrants: true,
          expires_at: row.expires_at
        };
      } else {
        // Neither a grant exists for this secret.
        // Do NOT expose the ciphertext — the caller cannot decrypt it regardless.
        secrets[row.key] = null;
      }
    }

    logAudit(req.user.id, projectId, 'secret_read', { env, method: 'pull' });
    // Log access for each secret that was actually pulled
    for (const row of pagedRows) {
      await logSecretAccess(row.id, req.user.id, 'read', req, { environment: env, key: row.key, method: 'pull' });
    }
    logger.info({ userId: req.user.id, projectId, env, limit: limitValue, offset, count: pagedRows.length }, 'Secrets pulled (CLI/env)');
    
    res.json({ secrets, limit: limitValue, offset, count: pagedRows.length, total: filteredRows.length });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, env }, 'Pull secrets failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/secrets/run?env=dev&branch=main
export const runSecrets = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const env = req.query.env as string;
  const branch = req.query.branch as string | undefined;
  if (!env) return res.status(400).json({ error: 'env query param required.' });
  if (!VALID_ENVS.has(env)) return res.status(400).json({ error: `Invalid environment. Must be one of: ${[...VALID_ENVS].join(', ')}.` });

  const limitValue = req.query.limit !== undefined ? normalizePositiveInteger(req.query.limit, 1000) : undefined;
  const offset = Math.max(normalizeNonNegativeInteger(req.query.offset, 0), 0);

  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, env);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    const allRows = await loadSecretsForEnvironment(projectId, env, branch);
    const accessibleRows = getAccessibleRows(allRows, req.user.id);
    const filteredRows = applyQueryFilters(accessibleRows, req.query.prefix, req.query.search);
    const pagedRows = paginateRows(filteredRows, limitValue, offset);


    const secrets: Record<string, any> = {};

    const secretIds = pagedRows.map(r => r.id);
    let grantsMap: Record<string, any> = {};
    if (secretIds.length > 0) {
      const grantsResult = await query(
        'SELECT secret_id, encrypted_secret_key FROM secret_grants WHERE secret_id = ANY($1) AND user_id = $2',
        [secretIds, req.user.id]
      );
      for (const row of grantsResult.rows) grantsMap[row.secret_id] = row;
    }

    for (const row of pagedRows) {
      const grant = grantsMap[row.id];

      // RESTRICTED ACCESS ENFORCEMENT:
      // can_view=false secrets are strictly omitted from CLI injection (denv run)
      // UNLESS the user has been explicitly granted an E2EE key for it.
      if (row.can_view === false && !grant) {
        // Fire-and-forget notification for attempted access to restricted secret
        notifyRestrictedAccess(projectId, req.user.id, row.key, env).catch(() => {});
        continue;
      }

      let val: any = null;
      if (grant) {
        val = {
          id: row.id,
          encryptedValue: row.encrypted_value,
          encryptedSecretKey: grant.encrypted_secret_key,
          hasSecretGrants: true,
          expires_at: row.expires_at
        };
      } else {
        // Neither a grant exists for this secret.
        // Do NOT expose the ciphertext — the caller cannot decrypt it regardless.
        val = null;
      }
      secrets[row.key] = val;
    }

    logAudit(req.user.id, projectId, 'secret_read', { env, method: 'run' });
    // Log access for each secret that was actually accessed
    for (const row of pagedRows) {
      await logSecretAccess(row.id, req.user.id, 'read', req, { environment: env, key: row.key, method: 'run' });
    }
    logger.info({ userId: req.user.id, projectId, env, limit: limitValue, offset, count: Object.keys(secrets).length }, 'Secrets run (CLI injection)');
    
    res.json({ secrets, limit: limitValue, offset, count: Object.keys(secrets).length, total: filteredRows.length });

  } catch (err: any) {
    logger.error({ err: err.message, projectId, env }, 'Run secrets failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secrets/sync
export const syncSecrets = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { fromEnv, toEnv } = req.body;

  if (!fromEnv || !toEnv) {
    return res.status(400).json({ error: 'fromEnv and toEnv are required.' });
  }
  if (fromEnv === toEnv) {
    return res.status(400).json({ error: 'fromEnv and toEnv must be different.' });
  }
  if (!VALID_ENVS.has(fromEnv) || !VALID_ENVS.has(toEnv)) {
    return res.status(400).json({ error: `Invalid environment. Must be one of: ${[...VALID_ENVS].join(', ')}.` });
  }

  try {
    // ZERO-TRUST-01 FIX: syncSecrets previously allowed ANY project member with
    // access to both environments to copy secrets across environments.
    // Syncing between environments (especially dev->prod or prod->dev) is a
    // privileged operation that must be restricted to project owners and admins.
    const ownerCheck = await query(
      'SELECT created_by FROM projects WHERE id = $1',
      [projectId],
    );
    if (!ownerCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    if (!req.user.is_platform_admin && ownerCheck.rows[0].created_by !== req.user.id) {
      logger.warn({ userId: req.user.id, projectId, fromEnv, toEnv }, 'syncSecrets denied: only project owners or admins may sync environments');
      return res.status(403).json({ error: 'Only project owners or admins can sync environments.' });
    }

    const fromProj = await getProjectWithAccess(projectId, req.user.id, req.user.role, fromEnv);
    const toProj = await getProjectWithAccess(projectId, req.user.id, req.user.role, toEnv);
    if (!fromProj || !toProj) return res.status(403).json({ error: 'Access denied to one or both environments.' });

    // BUG-03 FIX: Split sync into two phases.
    // Phase 1: Copy secret rows only (without grants).
    // Phase 2: Re-validate which users have toEnv access, then copy only their grants.
    // This prevents dev-only members from receiving prod grants via sync.

    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');

      // Phase 1 — sync secret rows (shared secrets only, not personal)
      // Sync includes branch - branch-specific secrets sync to same branch in target env
      const secretSyncResult = await client2.query(
        `WITH source_secrets AS (
           SELECT id as old_id, key, encrypted_value, metadata, can_view, branch
           FROM secrets
           WHERE project_id = $1 AND environment = $4 AND user_id IS NULL
         )
         INSERT INTO secrets (project_id, user_id, environment, branch, type, key, encrypted_value, metadata, can_view, created_by)
         SELECT $1, NULL, $2, branch, 'env', key, encrypted_value, metadata, can_view, $3
         FROM source_secrets
         ON CONFLICT (project_id, environment, branch, key, user_id) DO UPDATE SET
           encrypted_value = EXCLUDED.encrypted_value,
           metadata = EXCLUDED.metadata,
           can_view = EXCLUDED.can_view,
           updated_at = now()
         RETURNING id, key`,
        [projectId, toEnv, req.user.id, fromEnv]
      );

      // Phase 2 — validate toEnv access for grant recipients
      const toEnvMembersResult = await client2.query(
        `SELECT user_id FROM project_members
         WHERE project_id = $1
           AND $2 = ANY(environments)
           AND (expires_at IS NULL OR expires_at > now())`,
        [projectId, toEnv]
      );
      const validToEnvMembers = new Set(toEnvMembersResult.rows.map((r: any) => r.user_id));

      // Build key → new secret_id map for grant insertion
      const keyToNewId: Record<string, string> = {};
      for (const row of secretSyncResult.rows) {
        keyToNewId[row.key] = row.id;
      }

      if (secretSyncResult.rows.length > 0 && validToEnvMembers.size > 0) {
        // Fetch grants for the source secrets, filtered to valid toEnv members
        const sourceKeys = secretSyncResult.rows.map((r: any) => r.key);
        const sourceGrantsResult = await client2.query(
          `SELECT sg.secret_id, sg.user_id, sg.encrypted_secret_key, sg.can_read, sg.can_write, s.key
           FROM secret_grants sg
           JOIN secrets s ON s.id = sg.secret_id
           WHERE sg.secret_id IN (
             SELECT id FROM secrets WHERE project_id = $1 AND environment = $4 AND key = ANY($5::text[])
           )
           AND sg.user_id = ANY($2::uuid[])`,
          [projectId, Array.from(validToEnvMembers), toEnv, fromEnv, sourceKeys]
        );

        for (const grant of sourceGrantsResult.rows) {
          const newSecretId = keyToNewId[grant.key];
          if (!newSecretId) continue;
          await client2.query(
            `INSERT INTO secret_grants (secret_id, user_id, encrypted_secret_key, can_read, can_write)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (secret_id, user_id) DO UPDATE SET
               encrypted_secret_key = EXCLUDED.encrypted_secret_key,
               can_read = EXCLUDED.can_read,
               can_write = EXCLUDED.can_write`,
            [newSecretId, grant.user_id, grant.encrypted_secret_key, grant.can_read, grant.can_write]
          );
        }
      }

      await client2.query('COMMIT');
      await invalidateSecretCache(projectId, [fromEnv, toEnv]);
      // Also invalidate any branch-specific caches for these environments
      // Note: This is a simplified approach - in production you might want to track branch-specific secrets
      // MIN-NEW-05 FIX: rowCount is typed as number | null in pg >= 8; coalesce to 0.
      const syncedCount = secretSyncResult.rowCount ?? 0;
      logAudit(req.user.id, projectId, 'secret_sync', { from: fromEnv, to: toEnv, count: syncedCount }, { waitForWrite: true });
      logger.info({ userId: req.user.id, projectId, from: fromEnv, to: toEnv, count: syncedCount }, 'Secrets synced across environments');

      res.json({ success: true, count: syncedCount });
    } catch (syncErr: any) {
      await client2.query('ROLLBACK');
      throw syncErr;
    } finally {
      client2.release();
    }
  } catch (err: any) {
    logger.error({ err: err.message, projectId, from: fromEnv, to: toEnv }, 'Secret sync failed');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/secrets/:secretId/versions - Get version history
export const getSecretVersions = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  try {
    const secretRes = await query(
      'SELECT environment, key FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    if (!secretRes.rows.length) return res.status(404).json({ error: 'Secret not found.' });

    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretRes.rows[0].environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    const result = await query(
      `SELECT id, version_number, metadata, created_by, created_at
       FROM secret_versions
       WHERE secret_id = $1
       ORDER BY version_number DESC
       LIMIT $2 OFFSET $3`,
      [secretId, limit, offset]
    );

    const countResult = await query(
      'SELECT COUNT(*) as total FROM secret_versions WHERE secret_id = $1',
      [secretId]
    );

    res.json({
      versions: result.rows,
      total: parseInt(countResult.rows[0].total, 10),
      limit,
      offset
    });
  } catch (err: any) {
    logger.error({ err: err.message, secretId }, 'Failed to get secret versions');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secrets/:secretId/rollback/:versionNumber - Rollback to specific version
export const rollbackSecret = async (req: any, res: Response) => {
  const { projectId, secretId, versionNumber } = req.params;
  const version = parseInt(versionNumber, 10);

  if (isNaN(version) || version < 1) {
    return res.status(400).json({ error: 'Invalid version number.' });
  }

  const client = await pool.connect();
  try {
    const secretRes = await client.query(
      'SELECT environment, key, encrypted_value FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    if (!secretRes.rows.length) return res.status(404).json({ error: 'Secret not found.' });

    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretRes.rows[0].environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    await client.query('BEGIN');

    // Get the version to rollback to
    const versionRes = await client.query(
      'SELECT encrypted_value, metadata FROM secret_versions WHERE secret_id = $1 AND version_number = $2',
      [secretId, version]
    );
    if (!versionRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Version not found.' });
    }

    // Save current version before rollback
    const currentVersionRes = await client.query(
      'SELECT COALESCE(MAX(version_number), 0) as max_version FROM secret_versions WHERE secret_id = $1',
      [secretId]
    );
    const nextVersion = (parseInt(currentVersionRes.rows[0].max_version, 10) || 0) + 1;

    await client.query(
      `INSERT INTO secret_versions (secret_id, version_number, encrypted_value, metadata, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [secretId, nextVersion, secretRes.rows[0].encrypted_value, {}, req.user.id]
    );

    // Rollback to the target version
    await client.query(
      `UPDATE secrets
       SET encrypted_value = $1, metadata = $2, updated_at = now()
       WHERE id = $3`,
      [versionRes.rows[0].encrypted_value, versionRes.rows[0].metadata, secretId]
    );

    await client.query('COMMIT');

    logAudit(req.user.id, projectId, 'secret_rollback', { 
      env: secretRes.rows[0].environment, 
      key: secretRes.rows[0].key,
      toVersion: version 
    }, { waitForWrite: true });
    await logSecretAccess(secretId, req.user.id, 'rollback', req, { 
      environment: secretRes.rows[0].environment, 
      key: secretRes.rows[0].key,
      toVersion: version 
    });
    await invalidateSecretCache(projectId, secretRes.rows[0].environment);
    logger.info({ userId: req.user.id, secretId, version }, 'Secret rolled back');

    res.json({ success: true, rolledBackTo: version });
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err: err.message, secretId, version }, 'Secret rollback failed');
    res.status(500).json({ error: 'Internal server error.' });
  } finally {
    client.release();
  }
};

// PATCH /projects/:projectId/secrets/:secretId/expiration - Set secret expiration
export const setSecretExpiration = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  const { expires_at } = req.body;

  // Validate expires_at format
  if (expires_at !== null && expires_at !== undefined) {
    const date = new Date(expires_at);
    if (isNaN(date.getTime())) {
      return res.status(400).json({ error: 'Invalid expires_at format. Use ISO 8601 date string.' });
    }
    if (date <= new Date()) {
      return res.status(400).json({ error: 'Expiration date must be in the future.' });
    }
  }

  try {
    const secretRes = await query(
      'SELECT environment, key FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    if (!secretRes.rows.length) return res.status(404).json({ error: 'Secret not found.' });

    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretRes.rows[0].environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    const result = await query(
      'UPDATE secrets SET expires_at = $1 WHERE id = $2 AND project_id = $3 RETURNING key, environment, expires_at',
      [expires_at || null, secretId, projectId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Secret not found.' });
    }

    logAudit(req.user.id, projectId, 'secret_expiration_set', {
      env: result.rows[0].environment,
      key: result.rows[0].key,
      expiresAt: result.rows[0].expires_at
    }, { waitForWrite: true });
    await invalidateSecretCache(projectId, result.rows[0].environment);
    logger.info({ userId: req.user.id, secretId, expires_at }, 'Secret expiration updated');

    res.json({ success: true, expiresAt: result.rows[0].expires_at });
  } catch (err: any) {
    logger.error({ err: err.message, secretId }, 'Failed to set secret expiration');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /projects/:projectId/secrets/:secretId/access-logs - Get granular access logs for a secret
export const getSecretAccessLogs = async (req: any, res: Response) => {
  const { projectId, secretId } = req.params;
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  try {
    const secretRes = await query(
      'SELECT environment FROM secrets WHERE id = $1 AND project_id = $2',
      [secretId, projectId]
    );
    if (!secretRes.rows.length) return res.status(404).json({ error: 'Secret not found.' });

    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, secretRes.rows[0].environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });

    const result = await query(
      `SELECT sal.id, sal.access_type, sal.ip_address, sal.user_agent, sal.metadata, sal.created_at,
              u.name as user_name, u.email as user_email
       FROM secret_access_logs sal
       JOIN users u ON u.id = sal.user_id
       WHERE sal.secret_id = $1
       ORDER BY sal.created_at DESC
       LIMIT $2 OFFSET $3`,
      [secretId, limit, offset]
    );

    const countResult = await query(
      'SELECT COUNT(*) as total FROM secret_access_logs WHERE secret_id = $1',
      [secretId]
    );

    // Map to camelCase and strip email for non-admins
    const SNAKE_CAMEL: Record<string, string> = {
      access_type: 'accessType', ip_address: 'ipAddress', user_agent: 'userAgent',
      created_at: 'createdAt', user_name: 'userName', user_email: 'userEmail',
    };
    const logs = result.rows.map((row: any) => {
      const mapped: Record<string, any> = {};
      for (const [k, v] of Object.entries(row)) {
        mapped[SNAKE_CAMEL[k] ?? k] = v;
      }
      if (!req.user.is_platform_admin) {
        delete mapped.userEmail;
      }
      return mapped;
    });

    res.json({
      logs,
      total: parseInt(countResult.rows[0].total, 10),
      limit,
      offset
    });
  } catch (err: any) {
    logger.error({ err: err.message, secretId }, 'Failed to get secret access logs');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/secrets/bulk
export const bulkUpsertSecrets = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { environment, secrets, isPersonal } = req.body;
  // ZERO-TRUST-02 FIX: Cap the secrets array to prevent N×M DB query bombs.
  // MED-01 FIX: Reduced from 500 to 100 secrets per request.
  const MAX_BULK_SECRETS = 100;
  if (!environment || !secrets || !Array.isArray(secrets)) {
    return res.status(400).json({ error: 'Invalid payload: environment and secrets[] are required.' });
  }
  if (secrets.length > MAX_BULK_SECRETS) {
    return res.status(400).json({ error: `Too many secrets in a single bulk request. Maximum is ${MAX_BULK_SECRETS}.` });
  }
  // MED-10: Validate environment at entry point before any DB work
  if (!VALID_ENVS.has(environment)) {
    return res.status(400).json({ error: `Invalid environment. Must be one of: ${[...VALID_ENVS].join(', ')}.` });
  }

  const client = await pool.connect();
  try {
    const project = await getProjectWithAccess(projectId, req.user.id, req.user.role, environment);
    if (!project) return res.status(403).json({ error: 'Access denied.' });


    const userId = isPersonal ? req.user.id : null;

    const normalizedSecrets = secrets
      .filter((s: any) => {
        if (!s || typeof s.key !== 'string' || s.key.trim().length === 0) return false;
        if (s.key.trim().length > 255) return false;
        // Reject keys with invalid characters (path traversal, etc.)
        if (!/^[A-Za-z0-9_.\-]+$/.test(s.key.trim())) return false;
        // CRIT-03 FIX: encryptedValue is REQUIRED - value is deprecated
        if (s.encryptedValue === undefined) return false;
        // CRIT-03 FIX: Must have valid ciphertext format
        if (!isValidCiphertextFormat(s.encryptedValue)) return false;
        return true;
      })
      .map((s: any) => {
        return {
          key: s.key.trim(),
          encryptedValue: s.encryptedValue,
          secretKeyGrants: s.secretKeyGrants || [],
          type: typeof s.type === 'string' && s.type.length ? s.type : 'env',
          metadata: s.metadata || {},
          can_view: s.can_view ?? true,
          branch: s.branch || null,
        };
      });

    // HARD-02 FIX: Validate metadata schema for all secrets in bulk
    for (const secret of normalizedSecrets) {
      if (!validateMetadata(secret.metadata)) {
        return res.status(400).json({ error: `Invalid metadata for secret key "${secret.key}": must be a JSON object with string keys and primitive values (max 2 levels deep).` });
      }
      // CRIT-03 FIX: Validate ciphertext format for each secret in bulk
      if (!isValidCiphertextFormat(secret.encryptedValue)) {
        return res.status(400).json({ error: `Invalid ciphertext format for secret "${secret.key}": must be { iv: hex(24), content: hex, tag: hex(32) }.` });
      }
    }

    if (!normalizedSecrets.length) {
      return res.status(400).json({ error: 'No valid secrets provided for bulk upsert.' });
    }

    logger.info({ userId: req.user.id, projectId, env: environment, count: normalizedSecrets.length }, 'Bulk upsert started');

    await client.query('BEGIN');
    let processedCount = 0;

    // MED-08 FIX: Validate grant recipients have BOTH project membership AND
    // explicit access to this specific environment. Previously only checked project
    // membership, meaning a 'dev'-only member could receive grants for 'prod' secrets.
    const membersResult = await client.query(
      `SELECT user_id FROM project_members
       WHERE project_id = $1
         AND $2 = ANY(environments)
         AND (expires_at IS NULL OR expires_at > now())`,
      [projectId, environment],
    );
    const validMemberIds = new Set(membersResult.rows.map((r: any) => r.user_id));

    for (const secret of normalizedSecrets) {
      const result = await client.query(
        `INSERT INTO secrets (project_id, user_id, environment, branch, type, key, encrypted_value, metadata, can_view, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (project_id, environment, branch, key, user_id) DO UPDATE SET
           encrypted_value = EXCLUDED.encrypted_value,
           can_view = EXCLUDED.can_view,
           metadata = COALESCE(EXCLUDED.metadata, secrets.metadata),
           updated_at = now()
         RETURNING id`,
        // BUG-02 FIX: pass object directly — pg serializes JSONB
        [projectId, userId, environment, secret.branch, secret.type, secret.key, secret.encryptedValue, secret.metadata, secret.can_view, req.user.id]
      );

      const secretId = result.rows[0].id;

      // SILENT-09 FIX: Delete old grants before inserting new ones for this secret.
      // Without this, users removed from the grant list in a bulk upsert retain
      // their encrypted_secret_key — they can still decrypt the secret.
      if (secret.secretKeyGrants && Array.isArray(secret.secretKeyGrants) && secret.secretKeyGrants.length > 0) {
        await client.query('DELETE FROM secret_grants WHERE secret_id = $1', [secretId]);
      }

      if (secret.secretKeyGrants && Array.isArray(secret.secretKeyGrants)) {
        for (const grant of secret.secretKeyGrants) {
          if (!grant.userId || !grant.encryptedSecretKey || !validMemberIds.has(grant.userId)) {
            if (grant.userId && !validMemberIds.has(grant.userId)) {
              logger.warn(
                { grantUserId: grant.userId, projectId, environment },
                'Bulk upsert: Skipped grant — user does not have access to this environment',
              );
            }
            continue;
          }
          await client.query(
            `INSERT INTO secret_grants (secret_id, user_id, encrypted_secret_key, can_read, can_write)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (secret_id, user_id) DO UPDATE SET
               encrypted_secret_key = EXCLUDED.encrypted_secret_key,
               can_read = EXCLUDED.can_read,
               can_write = EXCLUDED.can_write`,
            [secretId, grant.userId, grant.encryptedSecretKey, grant.canRead ?? true, grant.canWrite ?? false]
          );
        }
      }
      processedCount++;
    }

    await client.query('COMMIT');
    await invalidateSecretCache(projectId, environment);
    logAudit(req.user.id, projectId, 'secret_bulk_write', { count: processedCount, env: environment }, { waitForWrite: true });
    logger.info({ userId: req.user.id, projectId, env: environment, count: processedCount }, 'Bulk upsert completed');

    res.json({ success: true, count: processedCount });
  } catch (err: any) {
    await client.query('ROLLBACK');
    logger.error({ err: err.message, projectId, env: environment }, 'Bulk upsert failed, transaction rolled back');
    res.status(500).json({ error: 'Internal server error.' });
  } finally {
    client.release();
  }
};




