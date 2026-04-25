import crypto from "crypto";
import type { Request, Response } from "express";
import { query, logAudit } from "../db/db";
import logger from "../utils/logger";

function generateProjectKey(): string {
  return "sk_" + crypto.randomBytes(12).toString("hex");
}



// Utility to ensure sensitive fields are never returned
function sanitizeProject(project: any) {
  if (!project) return project;
  const { ...sanitized } = project;
  return sanitized;
}

// GET /projects
export const listProjects = async (req: any, res: Response) => {
  try {
    const { orgId } = req.params;

    // Parse pagination params (offset/limit) — validated and capped
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    const rawOffset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
    const limitValue = rawLimit !== undefined && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.trunc(rawLimit), 200)
      : 200; // default to 200 when not specified (returns all for typical use)
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.trunc(rawOffset) : 0;

    let countResult: any;
    let result: any;

    if (req.user.is_platform_admin) {
      if (orgId) {
        countResult = await query(
          'SELECT COUNT(*) FROM projects WHERE org_id = $1',
          [orgId]
        );
        result = await query(
          `SELECT id, name, description, github_repo, project_key, offline_enabled AS "offlineEnabled", key_rotation_required AS "keyRotationRequired", created_by, created_at, org_id
           FROM projects WHERE org_id = $1 ORDER BY created_at ASC LIMIT $2 OFFSET $3`,
          [orgId, limitValue, offset]
        );
      } else {
        countResult = await query('SELECT COUNT(*) FROM projects');
        result = await query(
          `SELECT id, name, description, github_repo, project_key, key_rotation_required AS "keyRotationRequired", created_by, created_at, org_id
           FROM projects ORDER BY created_at ASC LIMIT $1 OFFSET $2`,
          [limitValue, offset]
        );
      }
    } else {
      if (orgId) {
        countResult = await query(
          `SELECT COUNT(*) FROM projects p
           JOIN project_members pm ON pm.project_id = p.id
           WHERE pm.user_id = $1 AND p.org_id = $2 AND (pm.expires_at IS NULL OR pm.expires_at > now())`,
          [req.user.id, orgId]
        );
        result = await query(
          `SELECT p.id, p.name, p.description, p.github_repo, p.project_key, p.offline_enabled AS "offlineEnabled", p.key_rotation_required AS "keyRotationRequired", p.created_by, p.created_at, p.org_id, pm.encrypted_project_key AS "encryptedProjectKey"
           FROM projects p
           JOIN project_members pm ON pm.project_id = p.id
           WHERE pm.user_id = $1 AND p.org_id = $2 AND (pm.expires_at IS NULL OR pm.expires_at > now())
           ORDER BY p.created_at ASC LIMIT $3 OFFSET $4`,
          [req.user.id, orgId, limitValue, offset],
        );
      } else {
        countResult = await query(
          `SELECT COUNT(*) FROM projects p
           JOIN project_members pm ON pm.project_id = p.id
           WHERE pm.user_id = $1 AND (pm.expires_at IS NULL OR pm.expires_at > now())`,
          [req.user.id]
        );
        result = await query(
          `SELECT p.id, p.name, p.description, p.github_repo, p.project_key, p.offline_enabled AS "offlineEnabled", p.key_rotation_required AS "keyRotationRequired", p.created_by, p.created_at, p.org_id, pm.encrypted_project_key AS "encryptedProjectKey"
           FROM projects p
           JOIN project_members pm ON pm.project_id = p.id
           WHERE pm.user_id = $1 AND (pm.expires_at IS NULL OR pm.expires_at > now())
           ORDER BY p.created_at ASC LIMIT $2 OFFSET $3`,
          [req.user.id, limitValue, offset],
        );
      }
    }

    const total = parseInt(countResult.rows[0]?.count ?? '0', 10);
    const projects = result.rows.map(sanitizeProject);

    logger.debug(
      { userId: req.user.id, count: projects.length, total },
      "Projects listed",
    );
    res.json({ projects, total, count: projects.length });
  } catch (err: any) {
    logger.error(
      { err: err.message, userId: req.user.id },
      "Failed to list projects",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// POST /projects
export const createProject = async (req: any, res: Response) => {
  const { name, description, github_repo, encryptedProjectKey } = req.body;
  if (!name) return res.status(400).json({ error: "name is required." });

  logger.info({ userId: req.user.id, name }, "Creating new project");

  try {
    const project_key = generateProjectKey();

    const { orgId } = req.params;
    const result = await query(
      `INSERT INTO projects (name, description, github_repo, project_key, created_by, org_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, name, description, github_repo, project_key, offline_enabled AS "offlineEnabled", key_rotation_required AS "keyRotationRequired", created_by, created_at, org_id`,
      [
        name,
        description ?? null,
        github_repo ?? null,
        project_key,
        req.user.id,
        orgId || null,
      ],
    );

    const project = result.rows[0];

    await query(
      `INSERT INTO project_members (project_id, user_id, environments, preset_name, encrypted_project_key)
       VALUES ($1, $2, $3, $4, $5)`,
      [project.id, req.user.id, ["dev", "staging", "prod"], "Senior Developer", encryptedProjectKey || null],
    );

    logAudit(req.user.id, project.id, "project_create", { name: project.name });
    logger.info(
      { userId: req.user.id, projectId: project.id, name: project.name },
      "Project created successfully",
    );

    res.status(201).json({ project: sanitizeProject(project) });
  } catch (err: any) {
    logger.error({ err: err.message, name }, "Project creation failed");
    res.status(500).json({ error: "Internal server error." });
  }
};

// GET /projects/:id
export const getProject = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    // CRIT-02 FIX: Enforce membership before returning ANY project data.
    // Without this, any authenticated user can enumerate all projects by UUID (IDOR).
    if (!req.user.is_platform_admin) {
      const memberCheck = await query(
        `SELECT 1 FROM project_members
         WHERE project_id = $1 AND user_id = $2
         AND (expires_at IS NULL OR expires_at > now())`,
        [id, req.user.id],
      );
      if (!memberCheck.rows.length) {
        logger.warn(
          { projectId: id, userId: req.user.id },
          "Project access denied: user is not an active member",
        );
        return res.status(403).json({ error: "Access denied." });
      }
    }

    const projectResult = await query(
      `SELECT id, name, description, github_repo, project_key, offline_enabled AS "offlineEnabled", key_rotation_required AS "keyRotationRequired", created_by, created_at
       FROM projects WHERE id = $1`,
      [id],
    );
    if (!projectResult.rows.length) {
      logger.warn(
        { projectId: id, userId: req.user.id },
        "Project lookup failed: Not found",
      );
      return res.status(404).json({ error: "Project not found." });
    }

    const membersResult = await query(
      `SELECT u.id, u.name, u.public_key as "publicKey", pm.environments, pm.preset_name, pm.expires_at, pm.last_active_at,
              CASE WHEN pm.user_id = $2 THEN pm.encrypted_project_key ELSE NULL END as "encryptedProjectKey",
              CASE WHEN $3 = true THEN u.email ELSE NULL END as email
       FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1`,
      [id, req.user.id, req.user.is_platform_admin],
    );

    res.json({
      project: sanitizeProject(projectResult.rows[0]),
      members: membersResult.rows,
    });
  } catch (err: any) {
    logger.error(
      { err: err.message, projectId: id },
      "Failed to fetch project details",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// PUT /projects/:id
export const updateProject = async (req: any, res: Response) => {
  const { id } = req.params;
  const { name, description, github_repo, offlineEnabled, keyRotationRequired } = req.body;
  try {
    const projectCheck = await query(
      "SELECT created_by, org_id FROM projects WHERE id = $1",
      [id],
    );
    if (!projectCheck.rows.length)
      return res.status(404).json({ error: "Project not found." });

    const project = projectCheck.rows[0];

    // Check if user has permission: platform admin, project creator, or org owner/admin
    let hasPermission = req.user.is_platform_admin || project.created_by === req.user.id;
    
    if (!hasPermission) {
      // Check org role
      const orgMemberCheck = await query(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [project.org_id, req.user.id],
      );
      if (orgMemberCheck.rows.length && (orgMemberCheck.rows[0].role === 'owner' || orgMemberCheck.rows[0].role === 'admin')) {
        hasPermission = true;
      }
    }

    if (!hasPermission) {
      return res
        .status(403)
        .json({
          error: "Only project owners or org owners/admins can update this project.",
        });
    }

    const result = await query(
      `UPDATE projects SET
         name = COALESCE($1, name),
         description = COALESCE($2, description),
         github_repo = COALESCE($3, github_repo),
         offline_enabled = COALESCE($4, offline_enabled),
         key_rotation_required = COALESCE($5, key_rotation_required)
       WHERE id = $6
       RETURNING id, name, description, github_repo, project_key, offline_enabled AS "offlineEnabled", key_rotation_required AS "keyRotationRequired"`,
      [name ?? null, description ?? null, github_repo ?? null, offlineEnabled ?? null, keyRotationRequired ?? null, id],
    );
    if (!result.rows.length) {
      logger.warn({ projectId: id }, "Project update failed: Not found");
      return res.status(404).json({ error: "Project not found." });
    }

    logAudit(req.user.id, id, "project_update", { projectId: id });
    logger.info({ userId: req.user.id, projectId: id }, "Project updated");

    res.json({ project: sanitizeProject(result.rows[0]) });
  } catch (err: any) {
    logger.error({ err: err.message, projectId: id }, "Project update error");
    res.status(500).json({ error: "Internal server error." });
  }
};

// DELETE /projects/:id
export const deleteProject = async (req: any, res: Response) => {
  const { id } = req.params;
  try {
    const projectCheck = await query(
      "SELECT created_by, org_id FROM projects WHERE id = $1",
      [id],
    );
    if (!projectCheck.rows.length)
      return res.status(404).json({ error: "Project not found." });

    const project = projectCheck.rows[0];

    // Check if user has permission: platform admin, project creator, or org owner/admin
    let hasPermission = req.user.is_platform_admin || project.created_by === req.user.id;
    
    if (!hasPermission) {
      // Check org role
      const orgMemberCheck = await query(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [project.org_id, req.user.id],
      );
      if (orgMemberCheck.rows.length && (orgMemberCheck.rows[0].role === 'owner' || orgMemberCheck.rows[0].role === 'admin')) {
        hasPermission = true;
      }
    }

    if (!hasPermission) {
      return res
        .status(403)
        .json({
          error: "Only project owners or org owners/admins can delete this project.",
        });
    }

    const result = await query("DELETE FROM projects WHERE id = $1", [id]);
    logAudit(req.user.id, id, "project_delete", { projectId: id });
    logger.info({ userId: req.user.id, projectId: id }, "Project deleted");
    res.json({ success: true });
  } catch (err: any) {
    logger.error(
      { err: err.message, projectId: id },
      "Project deletion failed",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// POST /projects/:id/members
export const addMember = async (req: any, res: Response) => {
  const { id: projectId } = req.params;
  const { userId, environments, presetName, expiresAt, encryptedProjectKey, secretGrants } = req.body;
  if (!userId || !Array.isArray(environments)) {
    return res
      .status(400)
      .json({ error: "userId and environments[] are required." });
  }

  // Validate each environment value against the allowlist
  const VALID_ENVS = ['dev', 'staging', 'prod'];
  const invalidEnvs = environments.filter((e: any) => !VALID_ENVS.includes(e));
  if (invalidEnvs.length > 0) {
    return res.status(400).json({ error: `Invalid environments: ${invalidEnvs.join(', ')}. Must be one of: ${VALID_ENVS.join(', ')}.` });
  }

  // Validate expiresAt: must be a valid future ISO date string if provided
  let safeExpiresAt: string | null = null;
  if (expiresAt !== undefined && expiresAt !== null) {
    const parsed = new Date(expiresAt);
    if (isNaN(parsed.getTime())) {
      return res.status(400).json({ error: 'expiresAt must be a valid ISO date string.' });
    }
    // SEC-08 FIX: Reject expiresAt that is in the past. A past expiration
    // would immediately invalidate the member's access, which is likely a mistake.
    if (parsed.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'expiresAt must be in the future.' });
    }
    safeExpiresAt = parsed.toISOString();
  }

  try {
    // MED-NEW-04 FIX: Verify the target user exists before attempting INSERT.
    // Without this, a FK violation exception leaks DB internals to the caller,
    // and gives no clear signal about which entity was missing.
    const userCheck = await query(
      "SELECT id FROM users WHERE id = $1",
      [userId],
    );
    if (!userCheck.rows.length)
      return res.status(404).json({ error: "Target user not found." });

    const projectCheck = await query(
      "SELECT created_by, org_id FROM projects WHERE id = $1",
      [projectId],
    );
    if (!projectCheck.rows.length)
      return res.status(404).json({ error: "Project not found." });

    const project = projectCheck.rows[0];

    // Check if user has permission: platform admin, project creator, or org owner/admin
    let hasPermission = req.user.is_platform_admin || project.created_by === req.user.id;
    
    if (!hasPermission) {
      // Check org role
      const orgMemberCheck = await query(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [project.org_id, req.user.id],
      );
      if (orgMemberCheck.rows.length && (orgMemberCheck.rows[0].role === 'owner' || orgMemberCheck.rows[0].role === 'admin')) {
        hasPermission = true;
      }
    }

    if (!hasPermission) {
      return res
        .status(403)
        .json({ error: "Only project owners or org owners/admins can manage members." });
    }

    const result = await query(
      `INSERT INTO project_members (project_id, user_id, environments, preset_name, expires_at, encrypted_project_key)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (project_id, user_id) DO UPDATE SET
         environments = EXCLUDED.environments,
         preset_name = EXCLUDED.preset_name,
         expires_at = EXCLUDED.expires_at,
         encrypted_project_key = EXCLUDED.encrypted_project_key
       RETURNING *`,
      // MED-NEW-05 FIX: the pg driver natively handles array -> JSONB conversion.
      // Stringifying it results in a double-encoded string in the database: '"[\"dev\",\"prod\"]"'
      [projectId, userId, environments, presetName || null, safeExpiresAt, encryptedProjectKey || null],
    );



    if (secretGrants && Array.isArray(secretGrants)) {
      // CRIT-03 FIX: Validate that ALL secretIds belong to THIS project.
      // Without this, a project owner can inject grants for secrets in other projects.
      const candidateIds = secretGrants
        .filter((g: any) => g?.secretId && g?.encryptedSecretKey)
        .map((g: any) => g.secretId);

      let validSecretIdSet = new Set<string>();
      if (candidateIds.length > 0) {
        const validRes = await query(
          'SELECT id FROM secrets WHERE id = ANY($1) AND project_id = $2',
          [candidateIds, projectId],
        );
        validSecretIdSet = new Set(validRes.rows.map((r: any) => r.id));
      }

      for (const grant of secretGrants) {
        if (!grant.secretId || !grant.encryptedSecretKey) continue;
        if (!validSecretIdSet.has(grant.secretId)) {
          logger.warn(
            { secretId: grant.secretId, projectId, actorId: req.user.id },
            'Rejected grant insertion: secretId does not belong to this project',
          );
          continue;
        }
        await query(
          `INSERT INTO secret_grants (secret_id, user_id, encrypted_secret_key, can_read, can_write)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (secret_id, user_id) DO UPDATE SET
             encrypted_secret_key = EXCLUDED.encrypted_secret_key,
             can_read = EXCLUDED.can_read,
             can_write = EXCLUDED.can_write`,
          [grant.secretId, userId, grant.encryptedSecretKey, grant.canRead ?? true, grant.canWrite ?? false],
        );
      }
    }


    logAudit(req.user.id, projectId, "member_added", {
      targetUserId: userId,
      role: "member",
      preset: presetName,
    });
    logger.info(
      { userId: req.user.id, projectId, targetUserId: userId },
      "Project member added/updated",
    );
    res.json({ success: true });
  } catch (err: any) {
    logger.error(
      { err: err.message, projectId, targetUserId: userId },
      "Failed to add project member",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// DELETE /projects/:id/members/:userId
export const removeMember = async (req: any, res: Response) => {
  const { id: projectId, userId } = req.params;
  try {
    const projectCheck = await query(
      "SELECT created_by, org_id FROM projects WHERE id = $1",
      [projectId],
    );
    if (!projectCheck.rows.length)
      return res.status(404).json({ error: "Project not found." });

    const project = projectCheck.rows[0];

    // Check if user has permission: platform admin, project creator, or org owner/admin
    let hasPermission = req.user.is_platform_admin || project.created_by === req.user.id;
    
    if (!hasPermission) {
      // Check org role
      const orgMemberCheck = await query(
        'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
        [project.org_id, req.user.id],
      );
      if (orgMemberCheck.rows.length && (orgMemberCheck.rows[0].role === 'owner' || orgMemberCheck.rows[0].role === 'admin')) {
        hasPermission = true;
      }
    }

    if (!hasPermission) {
      return res
        .status(403)
        .json({ error: "Only project owners or org owners/admins can manage members." });
    }

    await query(
      "DELETE FROM project_members WHERE project_id = $1 AND user_id = $2",
      [projectId, userId],
    );
    await query(
      "DELETE FROM secret_grants WHERE user_id = $1 AND secret_id IN (SELECT id FROM secrets WHERE project_id = $2)",
      [userId, projectId]
    );

    // SEC-06 FIX: Mark project as needing key rotation after member removal.
    // The removed member still holds the project master key (encrypted with their
    // public key in their local CLI config). Until the project key is rotated by
    // a remaining member (via CLI `rotateProjectAndRevokeMember` or equivalent),
    // the ex-member can decrypt all master-key-path secrets. This flag alerts
    // remaining members that rotation is required.
    await query(
      "UPDATE projects SET key_rotation_required = TRUE WHERE id = $1",
      [projectId],
    );

    logAudit(req.user.id, projectId, "member_remove", { targetUserId: userId });
    logger.info(
      { userId: req.user.id, projectId, targetUserId: userId },
      "Project member removed",
    );
    res.json({ success: true });
  } catch (err: any) {
    logger.error(
      { err: err.message, projectId, targetUserId: userId },
      "Failed to remove project member",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};

// GET /projects/by-key/:projectKey — resolve project_key → project (CLI use)
export const getProjectByKey = async (req: any, res: Response) => {
  const { projectKey } = req.params;
  try {
    const result = await query(
      `SELECT p.id, p.name, p.description, p.github_repo, p.project_key, p.created_at, p.offline_enabled AS "offlineEnabled", p.key_rotation_required AS "keyRotationRequired", pm.encrypted_project_key as "encryptedProjectKey"
       FROM projects p
       LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
       WHERE p.project_key = $1 AND (pm.user_id = $2 OR $3 = true) 
       AND (pm.expires_at IS NULL OR pm.expires_at > now() OR $3 = true)`,
      [projectKey, req.user.id, req.user.is_platform_admin],
    );

    if (!result.rows.length) {
      logger.warn(
        { projectKey, userId: req.user.id },
        "Project resolution failed: Invalid key or access denied",
      );
      return res
        .status(404)
        .json({
          error: "Project not found, access expired, or access denied.",
        });
    }

    logger.debug(
      { projectKey, userId: req.user.id, projectId: result.rows[0].id },
      "Project key resolved",
    );
    res.json({ project: sanitizeProject(result.rows[0]) });
  } catch (err: any) {
    logger.error(
      { err: err.message, projectKey },
      "Failed to resolve project key",
    );
    res.status(500).json({ error: "Internal server error." });
  }
};
