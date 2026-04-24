import { query } from '../db/db';
import logger from '../utils/logger';

// CRIT-05 FIX: Rewritten to use actual schema columns.
// Previous version referenced non-existent columns/tables:
//   projects.organization_id  → actually: projects.org_id
//   organization_members.organization_id → actually: organization_members.org_id
//   project_members.role → does NOT exist in schema
//   project_members.assigned_rule_template_id → does NOT exist
//   rule_template_rules table → does NOT exist

export type EffectiveAccess = {
  canRead: boolean;
  canWrite: boolean;
  source: string;
  orgRole: string | null;
  environments: string[];
};

/**
 * Resolve effective access for a user on a project+environment pair.
 * Returns null if the user has no membership at project level.
 */
export async function getProjectMemberAccess(
  projectId: string,
  userId: string,
  environment: string,
): Promise<EffectiveAccess | null> {
  try {
    const result = await query(
      `SELECT
         p.org_id,
         pm.environments,
         pm.expires_at,
         om.role AS org_role
       FROM projects p
       LEFT JOIN project_members pm
         ON pm.project_id = p.id AND pm.user_id = $2
         AND (pm.expires_at IS NULL OR pm.expires_at > now())
       LEFT JOIN organization_members om
         ON om.org_id = p.org_id AND om.user_id = $2
       WHERE p.id = $1`,
      [projectId, userId],
    );

    if (!result.rows.length) {
      logger.warn({ projectId, userId }, 'Policy evaluation: project not found');
      return null;
    }

    const row = result.rows[0];

    // No active project membership
    if (!row.environments) {
      logger.debug({ projectId, userId }, 'Policy evaluation: no active project membership');
      return null;
    }

    const orgRole: string | null = row.org_role ?? null;
    const environments: string[] = row.environments ?? [];

    // MED-04 DOCUMENTED DESIGN DECISION: Org owners and admins bypass environment
    // scoping and receive full read+write access to ALL environments (including 'prod')
    // in all projects under their organization.
    //
    // RATIONALE: Org admins have organizational oversight responsibility. Scoping them
    // out of prod would prevent incident response (e.g., a prod secret is broken and
    // the developer with prod access is unavailable). This is an explicit trust decision.
    //
    // SECURITY IMPLICATION: Any user with org 'owner' or 'admin' role has implicit
    // prod access to every project secret in the org. Do NOT grant org admin to
    // contractors or temporary contributors. Use project-level membership for them.
    //
    // If you want org admins to also be environment-scoped (stricter model), change:
    //   const hasEnvAccess = isOrgAdmin || environments.includes(environment);
    // to:
    //   const hasEnvAccess = environments.includes(environment);
    // and update canWrite accordingly.
    const isOrgAdmin = orgRole === 'owner' || orgRole === 'admin';
    const hasEnvAccess = isOrgAdmin || environments.includes(environment);

    const access: EffectiveAccess = {
      canRead: hasEnvAccess,
      canWrite: isOrgAdmin ? true : hasEnvAccess,
      source: isOrgAdmin ? 'org-admin-bypass' : 'project-membership',
      orgRole,
      environments,
    };

    logger.debug(
      { projectId, userId, environment, source: access.source, canRead: access.canRead, canWrite: access.canWrite },
      'Policy evaluated',
    );
    return access;
  } catch (err: any) {
    logger.error({ err: err.message, projectId, userId }, 'Policy evaluation failed');
    return null;
  }
}

/**
 * Get the organization role of a user. Returns null if not a member.
 */
export async function getOrganizationMemberRole(
  orgId: string,
  userId: string,
): Promise<string | null> {
  try {
    const result = await query(
      'SELECT role FROM organization_members WHERE org_id = $1 AND user_id = $2',
      [orgId, userId],
    );
    return result.rows.length ? (result.rows[0].role as string) : null;
  } catch (err: any) {
    logger.error({ err: err.message, orgId, userId }, 'Failed to fetch org member role');
    return null;
  }
}
