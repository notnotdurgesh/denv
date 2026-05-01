import { query } from '../db/db';
import { logAudit } from '../db/db';
import logger from '../utils/logger';
import type { Response } from 'express';

// Helper function to validate IP address format
function isValidIP(ip: string): boolean {
  const ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
  const ipv6Regex = /^(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}$/;
  return ipv4Regex.test(ip) || ipv6Regex.test(ip);
}

// Helper function to validate CIDR notation
function isValidCIDR(cidr: string): boolean {
  const cidrRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\/(?:[0-9]|[1-2][0-9]|3[0-2])$/;
  return cidrRegex.test(cidr);
}

// GET /projects/:projectId/ip-allowlist - List all IP allowlist entries for a project
export const listIPAllowlist = async (req: any, res: Response) => {
  const { projectId } = req.params;

  try {
    // Verify user has access to the project and check permissions
    const projectCheck = await query(
      `SELECT p.id, p.created_by, p.org_id, pm.user_id as member_id
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
       WHERE p.id = $1 AND (p.created_by = $2 OR pm.user_id = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin]
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    // Check if user is project owner, platform admin, or org admin/owner
    const isProjectOwner = projectCheck.rows[0].created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [projectCheck.rows[0].org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isProjectOwner && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only project owners, org admins, or platform admins can view IP allowlist.' });
    }

    const result = await query(
      `SELECT id, ip_address, ip_range, description, created_by, created_at
       FROM project_ip_allowlist
       WHERE project_id = $1
       ORDER BY created_at DESC`,
      [projectId]
    );

    res.json({ entries: result.rows });
  } catch (err: any) {
    logger.error({ err: err.message, projectId }, 'Failed to list IP allowlist');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// POST /projects/:projectId/ip-allowlist - Add IP to allowlist
export const addIPToAllowlist = async (req: any, res: Response) => {
  const { projectId } = req.params;
  const { ip_address, ip_range, description } = req.body;

  if (!ip_address) {
    return res.status(400).json({ error: 'ip_address is required.' });
  }

  if (!isValidIP(ip_address)) {
    return res.status(400).json({ error: 'Invalid IP address format.' });
  }

  if (ip_range && !isValidCIDR(ip_range)) {
    return res.status(400).json({ error: 'Invalid CIDR notation for ip_range.' });
  }

  // If ip_range not provided, default to single IP (/32 for IPv4)
  const finalIpRange = ip_range || (ip_address.includes(':') ? `${ip_address}/128` : `${ip_address}/32`);

  try {
    // Verify user has access to the project and check permissions
    const projectCheck = await query(
      `SELECT p.id, p.created_by, p.org_id
       FROM projects p
       WHERE p.id = $1 AND (p.created_by = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin]
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    // Check if user is project owner, platform admin, or org admin/owner
    const isProjectOwner = projectCheck.rows[0].created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [projectCheck.rows[0].org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isProjectOwner && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only project owners, org admins, or platform admins can add IP to allowlist.' });
    }

    // Check if IP already exists in allowlist
    const existing = await query(
      'SELECT id FROM project_ip_allowlist WHERE project_id = $1 AND ip_address = $2',
      [projectId, ip_address]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'IP address already in allowlist.' });
    }

    const result = await query(
      `INSERT INTO project_ip_allowlist (project_id, ip_address, ip_range, description, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, ip_address, ip_range, description, created_at`,
      [projectId, ip_address, finalIpRange, description || null, req.user.id]
    );

    logAudit(req.user.id, projectId, 'ip_allowlist_add', { ip_address, ip_range: finalIpRange });
    logger.info({ userId: req.user.id, projectId, ip_address, ip_range: finalIpRange }, 'IP added to allowlist');

    res.json({ entry: result.rows[0] });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, ip_address }, 'Failed to add IP to allowlist');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// DELETE /projects/:projectId/ip-allowlist/:id - Remove IP from allowlist
export const removeIPFromAllowlist = async (req: any, res: Response) => {
  const { projectId, id } = req.params;

  try {
    // Verify user has access to the project and check permissions
    const projectCheck = await query(
      `SELECT p.id, p.created_by, p.org_id
       FROM projects p
       WHERE p.id = $1 AND (p.created_by = $2 OR $3 = true)`,
      [projectId, req.user.id, req.user.is_platform_admin]
    );
    if (!projectCheck.rows.length) {
      return res.status(404).json({ error: 'Project not found or access denied.' });
    }

    // Check if user is project owner, platform admin, or org admin/owner
    const isProjectOwner = projectCheck.rows[0].created_by === req.user.id;
    const isPlatformAdmin = req.user.is_platform_admin;
    
    // Check if user is org admin/owner
    const orgCheck = await query(
      `SELECT role FROM organization_members 
       WHERE org_id = $1 AND user_id = $2 AND role IN ('admin', 'owner')`,
      [projectCheck.rows[0].org_id, req.user.id]
    );
    const isOrgAdminOrOwner = orgCheck.rows.length > 0;

    if (!isProjectOwner && !isPlatformAdmin && !isOrgAdminOrOwner) {
      return res.status(403).json({ error: 'Only project owners, org admins, or platform admins can remove IP from allowlist.' });
    }

    // Get the IP entry before deleting for logging
    const entry = await query(
      'SELECT ip_address, ip_range FROM project_ip_allowlist WHERE id = $1 AND project_id = $2',
      [id, projectId]
    );
    if (!entry.rows.length) {
      return res.status(404).json({ error: 'IP allowlist entry not found.' });
    }

    await query(
      'DELETE FROM project_ip_allowlist WHERE id = $1 AND project_id = $2',
      [id, projectId]
    );

    logAudit(req.user.id, projectId, 'ip_allowlist_remove', { 
      ip_address: entry.rows[0].ip_address, 
      ip_range: entry.rows[0].ip_range 
    });
    logger.info({ userId: req.user.id, projectId, ip_address: entry.rows[0].ip_address }, 'IP removed from allowlist');

    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err: err.message, projectId, id }, 'Failed to remove IP from allowlist');
    res.status(500).json({ error: 'Internal server error.' });
  }
};

// Helper function to check if an IP is in a CIDR range
function ipInCIDR(ip: string, cidr: string): boolean {
  const parts = cidr.split('/');
  const range = parts[0];
  const maskStr = parts[1];
  
  if (!range || !maskStr) {
    return false;
  }
  
  const maskBits = parseInt(maskStr, 10);
  if (isNaN(maskBits) || maskBits < 0 || maskBits > 32) {
    return false;
  }
  
  const ipParts = ip.split('.').map(Number);
  const rangeParts = range.split('.').map(Number);
  
  if (ipParts.length !== 4 || rangeParts.length !== 4) {
    return false;
  }
  
  const ipBits = ipParts.reduce((acc, octet) => acc << 8, 0) >>> 0;
  const rangeBits = rangeParts.reduce((acc, octet) => acc << 8, 0) >>> 0;
  
  const maskBitsCalc = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  
  return (ipBits & maskBitsCalc) === (rangeBits & maskBitsCalc);
}

// Helper function to check if an IP is in the allowlist
export async function isIPAllowed(projectId: string, clientIP: string): Promise<boolean> {
  try {
    // Check if project has any IP allowlist entries
    const allowlistCheck = await query(
      'SELECT COUNT(*) as count FROM project_ip_allowlist WHERE project_id = $1',
      [projectId]
    );

    const countValue = allowlistCheck.rows?.[0]?.count;
    const count = Number.parseInt(String(countValue ?? '0'), 10);
    
    // If no allowlist entries, allow all IPs (allowlist is optional)
    if (count === 0) {
      return true;
    }

    // Get all allowlist entries
    const result = await query(
      `SELECT ip_address, ip_range FROM project_ip_allowlist 
       WHERE project_id = $1`,
      [projectId]
    );

    // Check if IP matches any allowlist entry (exact match or CIDR range)
    for (const entry of result.rows) {
      // Exact IP match
      if (entry.ip_address === clientIP) {
        return true;
      }
      // CIDR range match
      if (entry.ip_range && entry.ip_range.includes('/')) {
        if (ipInCIDR(clientIP, entry.ip_range)) {
          return true;
        }
      }
    }

    return false;
  } catch (err) {
    logger.error({ err, projectId, clientIP }, 'Failed to check IP allowlist');
    // FAIL-CLOSED: On error, deny access for security (zero-trust)
    return false;
  }
}
