-- ============================================================
-- Migration 003: Session Logs and Enhanced Audit System
-- ============================================================

-- Session lifecycle logs for security monitoring
CREATE TABLE IF NOT EXISTS user_session_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id UUID REFERENCES user_sessions(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN (
        'session_created',
        'session_terminated',
        'session_expired',
        'session_revoked',
        'session_extended',
        'session_suspicious_activity'
    )),
    ip_address TEXT,
    user_agent TEXT,
    location_city TEXT,
    location_country TEXT,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT now()
);

-- Indexes for session logs
CREATE INDEX IF NOT EXISTS idx_session_logs_user_id ON user_session_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_session_logs_session_id ON user_session_logs (session_id);
CREATE INDEX IF NOT EXISTS idx_session_logs_action ON user_session_logs (action);
CREATE INDEX IF NOT EXISTS idx_session_logs_created_at ON user_session_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_session_logs_ip ON user_session_logs (ip_address);

-- Active sessions view for real-time monitoring
CREATE OR REPLACE VIEW active_sessions AS
SELECT 
    us.id as session_id,
    us.user_id,
    u.email as user_email,
    u.name as user_name,
    us.expires_at,
    us.created_at as session_started,
    EXTRACT(EPOCH FROM (us.expires_at - now())) / 60 as minutes_remaining,
    CASE 
        WHEN us.expires_at > now() THEN 'active'
        ELSE 'expired'
    END as status,
    -- Last activity from session logs if available
    (SELECT created_at FROM user_session_logs 
     WHERE user_id = us.user_id AND session_id = us.id 
     ORDER BY created_at DESC LIMIT 1) as last_activity
FROM user_sessions us
JOIN users u ON u.id = us.user_id
WHERE us.expires_at > now() - interval '24 hours';

-- Enhanced audit log statistics materialized view
CREATE MATERIALIZED VIEW IF NOT EXISTS audit_stats_daily AS
SELECT 
    date_trunc('day', created_at) as day,
    action,
    COUNT(*) as count,
    COUNT(DISTINCT user_id) as unique_users
FROM audit_logs
WHERE created_at > now() - interval '30 days'
GROUP BY date_trunc('day', created_at), action;

CREATE INDEX IF NOT EXISTS idx_audit_stats_daily_day ON audit_stats_daily (day);
CREATE INDEX IF NOT EXISTS idx_audit_stats_daily_action ON audit_stats_daily (action);

-- Function to refresh stats (call from cron)
CREATE OR REPLACE FUNCTION refresh_audit_stats()
RETURNS void AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY audit_stats_daily;
END;
$$ LANGUAGE plpgsql;

-- Add session tracking columns to user_sessions
ALTER TABLE user_sessions 
ADD COLUMN IF NOT EXISTS ip_address TEXT,
ADD COLUMN IF NOT EXISTS user_agent TEXT,
ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;

-- Create index for session monitoring
CREATE INDEX IF NOT EXISTS idx_user_sessions_last_activity ON user_sessions (last_activity_at);
