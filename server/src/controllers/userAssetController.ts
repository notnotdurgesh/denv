import crypto from 'crypto';
import type { Request, Response } from 'express';
import { query, logAudit } from '../db/db';
import logger from '../utils/logger';

// ── Encryption Helpers (Using SERVER_SECRET) ────────────────────────────────

function getServerKey() {
  const keyHex = process.env.SERVER_SECRET;
  if (!keyHex || keyHex.length < 64) throw new Error("Invalid SERVER_SECRET");
  return Buffer.from(keyHex.slice(0, 64), 'hex');
}

function encrypt(plaintext: string) {
  const key = getServerKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { iv: iv.toString('hex'), content: encrypted.toString('hex'), tag: tag.toString('hex') };
}

function decrypt(data: { iv: string; content: string; tag: string }): string {
  const key = getServerKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(data.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(data.tag, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(data.content, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
}

// ── Endpoints ────────────────────────────────────────────────────────────────

// GET /user-assets — List assets for the logged-in user
export const listMyAssets = async (req: any, res: Response) => {
  try {
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const rawOffset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
    const limitValue = rawLimit !== undefined && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.trunc(rawLimit), 200) : undefined;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;

    const countResult = await query(
      'SELECT COUNT(*) FROM user_assets WHERE user_id = $1',
      [req.user.id]
    );
    const total = parseInt(countResult.rows[0].count, 10);

    let sql = 'SELECT id, name, type, metadata, created_at FROM user_assets WHERE user_id = $1 ORDER BY created_at DESC';
    const params: any[] = [req.user.id];
    if (limitValue !== undefined) {
      params.push(limitValue, offset);
      sql += ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
    } else if (offset > 0) {
      params.push(offset);
      sql += ` OFFSET $${params.length}`;
    }

    const result = await query(sql, params);
    res.json({ assets: result.rows, total, count: result.rows.length });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user.id }, 'Failed to list user assets');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /user-assets/:id — Download/View specific asset
export const getAsset = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    // Admins can see any asset, users can only see their own
    let sqlQuery = 'SELECT * FROM user_assets WHERE id = $1';
    const params: any[] = [id];
    if (!req.user.is_platform_admin) {
      sqlQuery += ' AND user_id = $2';
      params.push(req.user.id);
    }

    const result = await query(sqlQuery, params);
    if (!result.rows.length) return res.status(404).json({ error: 'Asset not found.' });

    const asset = result.rows[0];
    const value = decrypt(asset.encrypted_value);

    logAudit(req.user.id, null, 'user_asset_access', { assetId: id, name: asset.name, details: `Accessed asset: ${asset.name}` });
    res.json({ ...asset, value });
  } catch (err: any) {
    logger.error({ err: err.message, assetId: id, userId: req.user.id }, 'Failed to get user asset');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /user-assets — Issue an asset to a user
// RBAC: Platform admins can issue to anyone, org admins/owners can issue to their org members, members can only issue to themselves
export const issueAsset = async (req: any, res: Response) => {
  let { userId, name, type, value, metadata } = req.body;
  
  // Determine if user can issue to others
  let canIssueToOthers = req.user.is_platform_admin;
  
  if (!canIssueToOthers && userId && userId !== req.user.id) {
    // Check if caller is admin/owner of target user's org
    const targetOrgs = await query(
      `SELECT org_id FROM organization_members WHERE user_id = $1`,
      [userId]
    );
    const callerOrgs = await query(
      `SELECT org_id, role FROM organization_members WHERE user_id = $1 AND role IN ('admin', 'owner')`,
      [req.user.id]
    );
    const callerAdminOrgs = callerOrgs.rows.map((r: any) => r.org_id);
    const sharedOrg = targetOrgs.rows.some((r: any) => callerAdminOrgs.includes(r.org_id));
    
    if (!sharedOrg) {
      return res.status(403).json({
        error: 'Access denied',
        message: 'You can only issue assets to yourself or your organization members'
      });
    }
    canIssueToOthers = true;
  }
  
  if (!canIssueToOthers) {
    userId = req.user.id; // Members can only issue to themselves
  }

  if (!userId || !name || !value) return res.status(400).json({ error: 'userId, name, and value are required.' });

  try {
    const encrypted = encrypt(String(value));
    const result = await query(
      `INSERT INTO user_assets (user_id, name, type, encrypted_value, metadata, issued_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, type, metadata, created_at`,
      // BUG-02 variant FIX: Do NOT call JSON.stringify() — pg driver auto-serializes objects for JSONB columns.
      [userId, name, type || 'file', encrypted, metadata || {}, req.user.id]
    );

    // Get target user name for audit log
    const targetUser = await query('SELECT name FROM users WHERE id = $1', [userId]);
    const targetUserName = targetUser.rows[0]?.name || 'Unknown';

    logAudit(req.user.id, null, 'user_asset_issue', { 
      targetUserId: userId, 
      targetUserName,
      name, 
      type: type || 'file', 
      details: `Issued ${type || 'file'} asset "${name}" to ${targetUserName}` 
    });
    res.status(201).json({ asset: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, userId: req.user.id, targetUserId: userId }, 'Failed to issue user asset');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /user-assets/:id — Revoke/Delete an asset
export const revokeAsset = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    const result = await query(
      'DELETE FROM user_assets WHERE id = $1' + (!req.user.is_platform_admin ? ' AND user_id = $2' : '') + ' RETURNING *',
      !req.user.is_platform_admin ? [id, req.user.id] : [id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Asset not found.' });

    // Get target user name for audit log
    const targetUser = await query('SELECT name FROM users WHERE id = $1', [result.rows[0].user_id]);
    const targetUserName = targetUser.rows[0]?.name || 'Unknown';

    logAudit(req.user.id, null, 'user_asset_revoke', { assetId: id, name: result.rows[0].name, targetUserName, details: `Revoked asset "${result.rows[0].name}" from ${targetUserName}` });
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, assetId: id, userId: req.user.id }, 'Failed to revoke user asset');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /users/:id/assets — List assets for a specific user (Admin/Owner only)
// RBAC: Caller must be platform admin OR org admin/owner of the same org as target user
export const listUserAssets = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    // Get caller's admin orgs
    const callerOrgs = await query(
      `SELECT org_id, role FROM organization_members WHERE user_id = $1 AND role IN ('admin', 'owner')`,
      [req.user.id]
    );
    const adminOrgs = callerOrgs.rows.map(r => r.org_id);

    // Get target user's orgs
    const targetOrgs = await query(
      `SELECT org_id FROM organization_members WHERE user_id = $1`,
      [id]
    );
    const targetOrgIds = targetOrgs.rows.map(r => r.org_id);

    // RBAC Check: Platform admin OR share at least one org where caller is admin/owner
    const canView = req.user.is_platform_admin || adminOrgs.some(orgId => targetOrgIds.includes(orgId));
    
    if (!canView) {
      return res.status(403).json({ 
        error: 'Access denied',
        message: 'Only organization administrators can view team member assets'
      });
    }

    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const rawOffset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
    const limitValue = rawLimit !== undefined && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.trunc(rawLimit), 200) : undefined;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;

    const countResult = await query(
      'SELECT COUNT(*) FROM user_assets WHERE user_id = $1',
      [id]
    );
    const total = parseInt(countResult.rows[0].count, 10);

    let sql = 'SELECT id, name, type, metadata, created_at FROM user_assets WHERE user_id = $1 ORDER BY created_at DESC';
    const params: any[] = [id];
    if (limitValue !== undefined) {
      params.push(limitValue, offset);
      sql += ` LIMIT $${params.length - 1} OFFSET $${params.length}`;
    } else if (offset > 0) {
      params.push(offset);
      sql += ` OFFSET $${params.length}`;
    }

    const result = await query(sql, params);
    res.json({ assets: result.rows, total, count: result.rows.length });
  } catch (err: any) {
    logger.error({ err: err.message, targetUserId: id, callerId: req.user.id }, 'Failed to list assets for user');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
