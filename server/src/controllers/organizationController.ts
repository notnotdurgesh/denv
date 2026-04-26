import type { Response } from 'express';
import { query, logAudit } from '../db/db';
import logger from '../utils/logger';

// GET /orgs
export const listOrgs = async (req: any, res: Response) => {
  try {
    let result;
    if (req.user.is_platform_admin) {
      result = await query(
        'SELECT id, name, created_by, created_at FROM organizations ORDER BY created_at ASC'
      );
    } else {
      result = await query(
        `SELECT o.id, o.name, o.created_by, o.created_at
         FROM organizations o
         JOIN organization_members om ON om.org_id = o.id
         WHERE om.user_id = $1
         ORDER BY o.created_at ASC`,
        [req.user.id]
      );
    }
    res.json({ orgs: result.rows, total: result.rows.length });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to list organizations');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /orgs
export const createOrg = async (req: any, res: Response) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required.' });

  try {
    const result = await query(
      `INSERT INTO organizations (name, created_by) VALUES ($1, $2)
       RETURNING id, name, created_by, created_at`,
      [name, req.user.id]
    );
    const org = result.rows[0];

    // Creator is automatically the 'owner'
    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [org.id, req.user.id, 'owner']
    );

    logAudit(req.user.id, null, 'org_create', { orgId: org.id, name: org.name });
    res.status(201).json({ org });
  } catch (err: any) {
    logger.error({ err: err.message }, 'Failed to create organization');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// GET /orgs/:id
export const getOrg = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    const orgResult = await query(
      'SELECT id, name, created_by, created_at FROM organizations WHERE id = $1',
      [id]
    );
    if (!orgResult.rows.length) return res.status(404).json({ error: 'Org not found.' });

    // BUG-06 FIX: Only expose is_platform_admin to platform admins.
    // Exposing global admin status to all org members is a reconnaissance vector.
    const membersResult = await query(
      `SELECT u.id, u.email, u.name, om.role as org_role
       FROM organization_members om
       JOIN users u ON u.id = om.user_id
       WHERE om.org_id = $1`,
      [id]
    );

    // Platform admins see the full picture; regular members see org role only
    const members = membersResult.rows.map((m: any) => {
      if ((req as any).user?.is_platform_admin) return { ...m, is_platform_admin: undefined }; // still omit for safety
      return m;
    });

    res.json({ org: orgResult.rows[0], members });
  } catch (err: any) {
    logger.error({ err: err.message, orgId: id }, 'Failed to get organization');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /orgs/:id
export const deleteOrg = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    const orgCheck = await query('SELECT id FROM organizations WHERE id = $1', [id]);
    if (!orgCheck.rows.length) return res.status(404).json({ error: 'Org not found.' });

    // HIGH-04 FIX: Check org role from organization_members, NOT the created_by field.
    // A legitimate org owner who did NOT create the org (i.e., was granted 'owner' role
    // via addMember) must be able to delete the org. Using created_by bypasses the RBAC
    // model and leaves a ghost creator with permanent delete power even after leaving.
    if (!req.user.is_platform_admin) {
      const memberCheck = await query(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [id, req.user.id],
      );
      if (!memberCheck.rows.length || memberCheck.rows[0].role !== 'owner') {
        logger.warn({ userId: req.user.id, orgId: id }, 'Delete org denied: not an org owner');
        return res.status(403).json({ error: 'Only organization owners can delete this organization.' });
      }
    }

    await query('DELETE FROM organizations WHERE id = $1', [id]);
    logAudit(req.user.id, id, 'org_delete', { orgId: id });
    logger.info({ userId: req.user.id, orgId: id }, 'Organization deleted');
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, orgId: id }, 'Failed to delete organization');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /orgs/:id/transfer - Transfer organization ownership to another member
export const transferOrgOwnership = async (req: any, res: Response) => {
  const { id: orgId } = req.params;
  const { newOwnerId } = req.body;

  if (!newOwnerId) {
    return res.status(400).json({ error: 'newOwnerId is required.' });
  }

  if (newOwnerId === req.user.id) {
    return res.status(400).json({ error: 'You are already the owner.' });
  }

  try {
    // Verify organization exists
    const orgCheck = await query('SELECT id, name FROM organizations WHERE id = $1', [orgId]);
    if (!orgCheck.rows.length) {
      return res.status(404).json({ error: 'Organization not found.' });
    }

    // Verify requester is org owner or platform admin
    if (!req.user.is_platform_admin) {
      const memberCheck = await query(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [orgId, req.user.id],
      );
      if (!memberCheck.rows.length || memberCheck.rows[0].role !== 'owner') {
        logger.warn({ userId: req.user.id, orgId }, 'Transfer ownership denied: not an org owner');
        return res.status(403).json({ error: 'Only organization owners can transfer ownership.' });
      }
    }

    // Verify new owner is a member of the organization
    const newOwnerCheck = await query(
      'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
      [orgId, newOwnerId],
    );
    if (!newOwnerCheck.rows.length) {
      return res.status(400).json({ error: 'Target user must be a member of this organization.' });
    }

    // Get current owner info for audit
    const currentOwnerResult = await query(
      'SELECT user_id FROM organization_members WHERE org_id = $1 AND role = $2',
      [orgId, 'owner']
    );
    const currentOwnerId = currentOwnerResult.rows[0]?.user_id;

    // Update current owner to 'admin' role
    if (currentOwnerId) {
      await query(
        'UPDATE organization_members SET role = $1 WHERE org_id = $2 AND user_id = $3',
        ['admin', orgId, currentOwnerId]
      );
    }

    // Update new owner to 'owner' role
    await query(
      'UPDATE organization_members SET role = $1 WHERE org_id = $2 AND user_id = $3',
      ['owner', orgId, newOwnerId]
    );

    // Log audit event
    await logAudit(req.user.id, orgId, 'org_ownership_transfer', {
      previousOwnerId: currentOwnerId,
      newOwnerId: newOwnerId
    }, { waitForWrite: true });

    logger.info({ 
      orgId, 
      previousOwnerId: currentOwnerId, 
      newOwnerId, 
      transferredBy: req.user.id 
    }, 'Organization ownership transferred');

    res.json({ 
      success: true, 
      message: `Ownership transferred to user ${newOwnerId}` 
    });
  } catch (err: any) {
    logger.error({ err: err.message, orgId }, 'Failed to transfer organization ownership');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /orgs/:id/members
export const addMember = async (req: any, res: Response) => {
  const { id: orgId } = req.params;
  const { userId, role } = req.body;
  if (!userId) return res.status(400).json({ error: 'userId is required.' });

  // SECURITY: Validate role against allowlist — reject any role not in this list.
  // Without this, an org admin could POST { role: 'owner' } to promote anyone.
  const VALID_ROLES = ['member', 'admin', 'owner'];
  const safeRole = VALID_ROLES.includes(role) ? role : 'member';
  
  // Only org owners can grant the 'owner' role
  if (role === 'owner' && req.orgRole !== 'owner') {
    logger.warn({ userId: req.user.id, orgId, targetUserId: userId, attemptedRole: role }, 'Org member add denied: owner promotion requires org owner');
    return res.status(403).json({ error: 'Only organization owners can assign the owner role.' });
  }
  const finalRole = role === 'owner' && req.orgRole === 'owner' ? 'owner' : safeRole;

  try {
    // Permission check (handled by middleware but added here for safety if called directly)
    if (!req.user.is_platform_admin && req.orgRole !== 'owner' && req.orgRole !== 'admin') {
       return res.status(403).json({ error: 'Only organization owners or admins can manage members.' });
    }

    await query(
      'INSERT INTO organization_members (org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role',
      [orgId, userId, finalRole]
    );
    logAudit(req.user.id, orgId, 'org_member_add', { targetUserId: userId, role: finalRole });
    logger.info({ adminId: req.user.id, orgId, targetUserId: userId, role: finalRole }, 'Org member added/updated');
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, orgId }, 'Failed to add org member');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /orgs/:id/members/:userId
export const removeMember = async (req: any, res: Response) => {
  const { id: orgId, userId } = req.params;
  try {
    // Permission check (handled by middleware)
    if (!req.user.is_platform_admin && req.orgRole !== 'owner' && req.orgRole !== 'admin') {
       return res.status(403).json({ error: 'Only organization owners or admins can manage members.' });
    }

    await query(
      'DELETE FROM organization_members WHERE org_id = $1 AND user_id = $2',
      [orgId, userId]
    );
    logAudit(req.user.id, orgId, 'org_member_remove', { targetUserId: userId });
    logger.info({ adminId: req.user.id, orgId, targetUserId: userId }, 'Org member removed');
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, orgId, userId }, 'Failed to remove org member');
    res.status(500).json({ error: 'Internal server error.' });
  }
};
