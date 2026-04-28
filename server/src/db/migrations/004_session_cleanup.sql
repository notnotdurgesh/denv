-- ============================================================
-- Migration 004: Session Logs Retention and Enhanced Security
-- ============================================================

-- Critical index: user_sessions.user_id is queried by deleteAllUserSessions,
-- listMySessions, cleanupExpiredSessions, and terminateSession — without this,
-- all those queries do sequential scans on the sessions table.
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions (user_id);

-- Critical index: organization_members.user_id is queried by getUserAdminOrgs
-- and all RBAC EXISTS subqueries. The PK is (org_id, user_id) which doesn't
-- help for user_id-only lookups. Without this, RBAC checks do seq scans.
CREATE INDEX IF NOT EXISTS idx_organization_members_user_id ON organization_members (user_id);

-- Add index for efficient cleanup queries on session logs
CREATE INDEX IF NOT EXISTS idx_session_logs_created_at_brin 
ON user_session_logs USING BRIN (created_at) 
WITH (pages_per_range = 128);

-- Add index for efficient cleanup queries on audit logs  
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at_brin
ON audit_logs USING BRIN (created_at)
WITH (pages_per_range = 128);

-- Add index for efficient cleanup queries on email logs
CREATE INDEX IF NOT EXISTS idx_email_logs_created_at_brin  
ON email_logs USING BRIN (created_at)
WITH (pages_per_range = 128);

-- Add partial index for expired invitations cleanup
CREATE INDEX IF NOT EXISTS idx_invitations_expired_cleanup 
ON invitations (expires_at) 
WHERE status = 'expired';

-- Function to get user org membership with role (for RBAC checks)
CREATE OR REPLACE FUNCTION get_user_org_membership(user_uuid UUID)
RETURNS TABLE (
    org_id UUID,
    role TEXT,
    org_name TEXT
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        om.org_id,
        om.role,
        o.name as org_name
    FROM organization_members om
    JOIN organizations o ON o.id = om.org_id
    WHERE om.user_id = user_uuid;
END;
$$ LANGUAGE plpgsql STABLE;

-- Function to check if user is member of specific orgs
CREATE OR REPLACE FUNCTION is_user_in_any_org(
    user_uuid UUID, 
    org_uuids UUID[]
)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM organization_members 
        WHERE user_id = user_uuid 
        AND org_id = ANY(org_uuids)
    );
END;
$$ LANGUAGE plpgsql STABLE;

-- Materialized view for org admin session visibility (refreshed periodically)
-- This view ensures admins can only see sessions of users in their orgs
CREATE MATERIALIZED VIEW IF NOT EXISTS org_user_sessions AS
SELECT 
    us.id as session_id,
    us.user_id,
    us.expires_at,
    us.created_at as session_started,
    us.ip_address,
    us.user_agent,
    us.last_activity_at,
    om.org_id,
    om.role as user_role_in_org,
    u.name as user_name,
    u.email as user_email
FROM user_sessions us
JOIN users u ON u.id = us.user_id
JOIN organization_members om ON om.user_id = us.user_id
WHERE us.expires_at > now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_org_user_sessions_pk 
ON org_user_sessions (session_id, org_id);

CREATE INDEX IF NOT EXISTS idx_org_user_sessions_org_id 
ON org_user_sessions (org_id);

CREATE INDEX IF NOT EXISTS idx_org_user_sessions_user_id 
ON org_user_sessions (user_id);

-- Function to refresh the materialized view
CREATE OR REPLACE FUNCTION refresh_org_user_sessions()
RETURNS void AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY org_user_sessions;
END;
$$ LANGUAGE plpgsql;

-- Add comment documenting the view purpose
COMMENT ON MATERIALIZED VIEW org_user_sessions IS 
'Restricted view of active sessions for org-level admin access control. 
Admins can only see sessions of users who are members of orgs they administer.
Refresh periodically via cron job or trigger.';
