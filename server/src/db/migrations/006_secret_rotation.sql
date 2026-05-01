-- ============================================================
-- Migration 006: Comprehensive Secret Rotation Framework
-- ============================================================
-- Features:
-- - Rotation policies (auto/manual, schedules, retention)
-- - Rotation history and audit trail
-- - Webhook notifications for rotation events
-- - Lambda/function integration for automatic secret generation
-- - Version management with metadata
-- - Rotation status tracking

-- ============================================================
-- 1. Secret Rotation Policies Table
-- ============================================================
CREATE TABLE IF NOT EXISTS secret_rotation_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    secret_id UUID REFERENCES secrets(id) ON DELETE CASCADE, -- NULL = project-wide default
    
    -- Rotation Configuration
    enabled BOOLEAN NOT NULL DEFAULT false,
    rotation_type TEXT NOT NULL DEFAULT 'manual' CHECK (rotation_type IN ('manual', 'automatic', 'scheduled')),
    
    -- Scheduling (for automatic rotation)
    rotation_interval_days INTEGER CHECK (rotation_interval_days > 0), -- e.g., 30, 90, 180 days
    schedule_cron TEXT, -- Cron expression for custom schedules (e.g., '0 2 * * 0' = weekly at 2 AM)
    next_rotation_at TIMESTAMPTZ,
    last_rotation_at TIMESTAMPTZ,
    
    -- Auto-rotation triggers
    rotate_on_expiration BOOLEAN DEFAULT false, -- Auto-rotate when secret expires
    rotate_on_compromise BOOLEAN DEFAULT true, -- Auto-rotate on security events
    
    -- Secret Generation Strategy
    generation_strategy TEXT DEFAULT 'random' CHECK (generation_strategy IN ('random', 'lambda', 'webhook', 'manual')),
    generation_config JSONB DEFAULT '{}', -- { lambda_arn, webhook_url, character_set, length, pattern }
    
    -- Version Retention Policy
    max_versions INTEGER DEFAULT 10 CHECK (max_versions > 0 AND max_versions <= 100),
    delete_old_versions BOOLEAN DEFAULT true,
    
    -- Rotation Workflow
    require_approval BOOLEAN DEFAULT false,
    approver_roles TEXT[] DEFAULT '{owner,admin}', -- Roles that can approve rotation
    
    -- Notification Settings
    notify_on_rotation BOOLEAN DEFAULT true,
    notify_channels TEXT[] DEFAULT '{email,webhook}', -- email, webhook, slack, teams
    notify_roles TEXT[] DEFAULT '{owner,admin}', -- Who to notify
    
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    
    -- Constraints
    UNIQUE (project_id, secret_id),
    CONSTRAINT valid_schedule CHECK (
        (rotation_type = 'automatic' AND rotation_interval_days IS NOT NULL) OR
        (rotation_type = 'scheduled' AND schedule_cron IS NOT NULL) OR
        (rotation_type = 'manual')
    )
);

CREATE INDEX IF NOT EXISTS idx_secret_rotation_policies_project_id ON secret_rotation_policies (project_id);
CREATE INDEX IF NOT EXISTS idx_secret_rotation_policies_secret_id ON secret_rotation_policies (secret_id) WHERE secret_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_secret_rotation_policies_next_rotation ON secret_rotation_policies (next_rotation_at) WHERE enabled = true AND next_rotation_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_secret_rotation_policies_enabled ON secret_rotation_policies (enabled, rotation_type);

COMMENT ON TABLE secret_rotation_policies IS 'Defines rotation policies for secrets - can be per-secret or project-wide defaults';

-- ============================================================
-- 2. Secret Rotation History Table (Comprehensive Audit)
-- ============================================================
CREATE TABLE IF NOT EXISTS secret_rotation_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    secret_id UUID REFERENCES secrets(id) ON DELETE SET NULL, -- NULL = bulk rotation
    policy_id UUID REFERENCES secret_rotation_policies(id) ON DELETE SET NULL,
    
    -- Rotation Details
    rotation_type TEXT NOT NULL CHECK (rotation_type IN ('manual', 'automatic', 'scheduled', 'bulk', 'emergency', 'rollback')),
    trigger_reason TEXT, -- 'scheduled', 'expiration', 'security_event', 'user_request', 'compromise_detected'
    
    -- Version Information
    old_version INTEGER,
    new_version INTEGER NOT NULL,
    previous_secret_value_hash TEXT, -- SHA-256 hash for integrity (NOT the actual value)
    
    -- Status Tracking
    status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('pending', 'in_progress', 'completed', 'failed', 'rolled_back', 'approved', 'rejected')),
    started_at TIMESTAMPTZ DEFAULT now(),
    completed_at TIMESTAMPTZ,
    failed_at TIMESTAMPTZ,
    failure_reason TEXT,
    
    -- Metadata
    metadata JSONB DEFAULT '{}', -- { rotation_duration_ms, webhook_notifications_sent, errors }
    
    -- Actor Information
    initiated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
    approved_at TIMESTAMPTZ,
    
    -- Rollback Information
    rolled_back_at TIMESTAMPTZ,
    rolled_back_by UUID REFERENCES users(id) ON DELETE SET NULL,
    rollback_reason TEXT,
    
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_secret_rotation_history_project_id ON secret_rotation_history (project_id);
CREATE INDEX IF NOT EXISTS idx_secret_rotation_history_secret_id ON secret_rotation_history (secret_id);
CREATE INDEX IF NOT EXISTS idx_secret_rotation_history_status ON secret_rotation_history (status);
CREATE INDEX IF NOT EXISTS idx_secret_rotation_history_created_at ON secret_rotation_history (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_secret_rotation_history_type ON secret_rotation_history (rotation_type);

COMMENT ON TABLE secret_rotation_history IS 'Complete audit trail of all secret rotation events';

-- ============================================================
-- 3. Rotation Webhooks Table (Event Notifications)
-- ============================================================
CREATE TABLE IF NOT EXISTS rotation_webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    secret_id UUID REFERENCES secrets(id) ON DELETE CASCADE, -- NULL = project-wide
    
    -- Webhook Configuration
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    method TEXT DEFAULT 'POST' CHECK (method IN ('POST', 'PUT', 'PATCH')),
    
    -- Security
    secret_header TEXT, -- Header name for signature (e.g., 'X-Webhook-Signature')
    secret_value_hash TEXT, -- bcrypt hash of the webhook secret
    
    -- Event Filtering
    events TEXT[] NOT NULL DEFAULT '{rotation.started,rotation.completed,rotation.failed}',
    -- Available events:
    -- rotation.started, rotation.completed, rotation.failed, rotation.rolled_back,
    -- rotation.approved, rotation.rejected, rotation.scheduled
    
    -- Payload Template (JSONB for flexibility)
    payload_template JSONB DEFAULT '{
        "event": "{{event}}",
        "secret_id": "{{secret_id}}",
        "secret_key": "{{secret_key}}",
        "project_id": "{{project_id}}",
        "rotation_id": "{{rotation_id}}",
        "timestamp": "{{timestamp}}",
        "environment": "{{environment}}",
        "triggered_by": "{{triggered_by}}",
        "old_version": "{{old_version}}",
        "new_version": "{{new_version}}"
    }'::jsonb,
    
    -- Retry Configuration
    max_retries INTEGER DEFAULT 3,
    retry_interval_seconds INTEGER DEFAULT 60,
    
    -- Status
    enabled BOOLEAN DEFAULT true,
    last_called_at TIMESTAMPTZ,
    last_status_code INTEGER,
    last_error TEXT,
    success_count INTEGER DEFAULT 0,
    failure_count INTEGER DEFAULT 0,
    
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_rotation_webhooks_project_id ON rotation_webhooks (project_id);
CREATE INDEX IF NOT EXISTS idx_rotation_webhooks_secret_id ON rotation_webhooks (secret_id) WHERE secret_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rotation_webhooks_enabled ON rotation_webhooks (enabled);

COMMENT ON TABLE rotation_webhooks IS 'Webhook configurations for secret rotation event notifications';

-- ============================================================
-- 3b. Webhook Secrets Table (Secure Signature Storage)
-- ============================================================
CREATE TABLE IF NOT EXISTS rotation_webhook_secrets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id UUID NOT NULL REFERENCES rotation_webhooks(id) ON DELETE CASCADE,
    
    -- Encrypted secret for HMAC signature generation
    encrypted_secret TEXT NOT NULL,
    
    -- Key version for rotation
    key_version INTEGER DEFAULT 1,
    
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rotation_webhook_secrets_webhook_id ON rotation_webhook_secrets (webhook_id);

COMMENT ON TABLE rotation_webhook_secrets IS 'Encrypted webhook secrets for HMAC signature generation';

-- ============================================================
-- 4. Rotation Approvals Table (Workflow Management)
-- ============================================================
CREATE TABLE IF NOT EXISTS rotation_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rotation_history_id UUID NOT NULL REFERENCES secret_rotation_history(id) ON DELETE CASCADE,
    
    -- Approval Request
    requested_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    requested_at TIMESTAMPTZ DEFAULT now(),
    
    -- Approval Response
    approved_by UUID REFERENCES users(id) ON DELETE CASCADE,
    approved_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
    
    -- Details
    comments TEXT,
    expires_at TIMESTAMPTZ NOT NULL, -- Approval requests expire
    
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rotation_approvals_rotation_id ON rotation_approvals (rotation_history_id);
CREATE INDEX IF NOT EXISTS idx_rotation_approvals_status ON rotation_approvals (status);
CREATE INDEX IF NOT EXISTS idx_rotation_approvals_expires_at ON rotation_approvals (expires_at) WHERE status = 'pending';

COMMENT ON TABLE rotation_approvals IS 'Rotation approval workflow for policies requiring approval';

-- ============================================================
-- 5. Lambda/Function Integration Table (External Secret Generation)
-- ============================================================
CREATE TABLE IF NOT EXISTS rotation_lambda_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    secret_id UUID REFERENCES secrets(id) ON DELETE CASCADE, -- NULL = reusable config
    
    -- Function Configuration
    name TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('aws_lambda', 'azure_function', 'gcp_function', 'webhook', 'custom')),
    
    -- Connection Details
    function_arn TEXT, -- For AWS Lambda
    function_url TEXT, -- For direct invocations
    api_endpoint TEXT, -- For webhooks/custom APIs
    
    -- Authentication
    auth_type TEXT DEFAULT 'iam_role' CHECK (auth_type IN ('iam_role', 'api_key', 'oauth', 'none')),
    auth_config JSONB DEFAULT '{}', -- { api_key_header, api_key_hash, oauth_token_url, etc. }
    
    -- Function Payload Template
    payload_template JSONB DEFAULT '{
        "action": "generate_secret",
        "project_id": "{{project_id}}",
        "secret_id": "{{secret_id}}",
        "secret_key": "{{secret_key}}",
        "environment": "{{environment}}",
        "previous_value": "{{previous_value}}",
        "rotation_context": "{{rotation_context}}"
    }'::jsonb,
    
    -- Expected Response Format
    response_mapping JSONB DEFAULT '{
        "value_path": "secret_value",
        "metadata_path": "metadata",
        "expires_at_path": "expires_at"
    }'::jsonb,
    
    -- Status
    enabled BOOLEAN DEFAULT true,
    timeout_seconds INTEGER DEFAULT 30,
    last_invoked_at TIMESTAMPTZ,
    last_status TEXT,
    last_error TEXT,
    
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_rotation_lambda_configs_project_id ON rotation_lambda_configs (project_id);
CREATE INDEX IF NOT EXISTS idx_rotation_lambda_configs_enabled ON rotation_lambda_configs (enabled);

COMMENT ON TABLE rotation_lambda_configs IS 'External function configurations for automatic secret generation during rotation';

-- ============================================================
-- 6. Enhancements to Existing Tables
-- ============================================================

-- Add rotation metadata to secrets table
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS rotation_policy_id UUID REFERENCES secret_rotation_policies(id) ON DELETE SET NULL;
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS rotation_count INTEGER DEFAULT 0;
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS last_rotated_at TIMESTAMPTZ;
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS next_scheduled_rotation TIMESTAMPTZ;
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS auto_rotate_enabled BOOLEAN DEFAULT false;

-- Add indexes for rotation queries
CREATE INDEX IF NOT EXISTS idx_secrets_rotation_policy ON secrets (rotation_policy_id) WHERE rotation_policy_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_secrets_next_rotation ON secrets (next_scheduled_rotation) WHERE next_scheduled_rotation IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_secrets_auto_rotate ON secrets (auto_rotate_enabled) WHERE auto_rotate_enabled = true;

-- Add version metadata to secret_versions
ALTER TABLE secret_versions ADD COLUMN IF NOT EXISTS rotation_id UUID REFERENCES secret_rotation_history(id) ON DELETE SET NULL;
ALTER TABLE secret_versions ADD COLUMN IF NOT EXISTS is_compromised BOOLEAN DEFAULT false;
ALTER TABLE secret_versions ADD COLUMN IF NOT EXISTS compromised_at TIMESTAMPTZ;
ALTER TABLE secret_versions ADD COLUMN IF NOT EXISTS compromised_reason TEXT;
ALTER TABLE secret_versions ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_secret_versions_rotation_id ON secret_versions (rotation_id);
CREATE INDEX IF NOT EXISTS idx_secret_versions_is_compromised ON secret_versions (is_compromised) WHERE is_compromised = true;

-- ============================================================
-- 7. Rotation Job Queue Table (For Async Processing)
-- ============================================================
CREATE TABLE IF NOT EXISTS rotation_job_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    
    -- Job Details
    job_type TEXT NOT NULL CHECK (job_type IN ('immediate_rotation', 'scheduled_rotation', 'bulk_rotation', 'cleanup_old_versions')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
    
    -- Target
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    secret_id UUID REFERENCES secrets(id) ON DELETE CASCADE, -- NULL = bulk
    policy_id UUID REFERENCES secret_rotation_policies(id) ON DELETE CASCADE,
    
    -- Job Data
    payload JSONB DEFAULT '{}',
    priority INTEGER DEFAULT 5, -- 1 = highest, 10 = lowest
    
    -- Scheduling
    scheduled_at TIMESTAMPTZ DEFAULT now(),
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    
    -- Processing
    worker_id TEXT, -- ID of worker processing this job
    attempt_count INTEGER DEFAULT 0,
    max_attempts INTEGER DEFAULT 3,
    last_error TEXT,
    
    -- Results
    result JSONB,
    rotation_history_id UUID REFERENCES secret_rotation_history(id) ON DELETE SET NULL,
    
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rotation_job_queue_status ON rotation_job_queue (status);
CREATE INDEX IF NOT EXISTS idx_rotation_job_queue_scheduled ON rotation_job_queue (scheduled_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_rotation_job_queue_project ON rotation_job_queue (project_id);
CREATE INDEX IF NOT EXISTS idx_rotation_job_queue_priority ON rotation_job_queue (priority, created_at);

COMMENT ON TABLE rotation_job_queue IS 'Queue for async rotation jobs to handle high-volume rotations';

-- ============================================================
-- 8. Functions and Triggers
-- ============================================================

-- Function to update next_rotation_at when policy changes
CREATE OR REPLACE FUNCTION update_next_rotation_time()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.enabled = true AND NEW.rotation_type IN ('automatic', 'scheduled') THEN
        IF NEW.rotation_interval_days IS NOT NULL THEN
            NEW.next_rotation_at := now() + (NEW.rotation_interval_days || ' days')::interval;
        ELSIF NEW.schedule_cron IS NOT NULL THEN
            -- For cron schedules, we'd need a cron parser; for now set to 24 hours
            NEW.next_rotation_at := now() + interval '24 hours';
        END IF;
    ELSE
        NEW.next_rotation_at := NULL;
    END IF;
    
    NEW.updated_at := now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_update_rotation_time ON secret_rotation_policies;
CREATE TRIGGER trigger_update_rotation_time
    BEFORE INSERT OR UPDATE ON secret_rotation_policies
    FOR EACH ROW
    EXECUTE FUNCTION update_next_rotation_time();

-- Function to cascade rotation policy changes to secrets
CREATE OR REPLACE FUNCTION cascade_rotation_policy()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.secret_id IS NULL THEN
        -- This is a project-wide policy - update secrets that reference it
        UPDATE secrets 
        SET rotation_policy_id = NEW.id,
            auto_rotate_enabled = NEW.enabled
        WHERE project_id = NEW.project_id 
          AND (rotation_policy_id IS NULL OR rotation_policy_id = NEW.id);
    ELSE
        -- This is a secret-specific policy
        UPDATE secrets 
        SET rotation_policy_id = NEW.id,
            auto_rotate_enabled = NEW.enabled
        WHERE id = NEW.secret_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trigger_cascade_rotation_policy ON secret_rotation_policies;
CREATE TRIGGER trigger_cascade_rotation_policy
    AFTER INSERT OR UPDATE ON secret_rotation_policies
    FOR EACH ROW
    EXECUTE FUNCTION cascade_rotation_policy();

-- ============================================================
-- 9. Views for Common Queries
-- ============================================================

-- View: Secrets requiring rotation
CREATE OR REPLACE VIEW v_secrets_requiring_rotation AS
SELECT 
    s.id as secret_id,
    s.key as secret_key,
    s.project_id,
    s.environment,
    s.last_rotated_at,
    s.next_scheduled_rotation,
    s.rotation_count,
    p.id as policy_id,
    p.rotation_type,
    p.rotation_interval_days,
    p.generation_strategy,
    CASE 
        WHEN s.next_scheduled_rotation <= now() THEN 'due'
        WHEN s.next_scheduled_rotation <= now() + interval '24 hours' THEN 'upcoming'
        ELSE 'scheduled'
    END as rotation_status,
    EXTRACT(EPOCH FROM (s.next_scheduled_rotation - now())) / 3600 as hours_until_rotation
FROM secrets s
LEFT JOIN secret_rotation_policies p ON s.rotation_policy_id = p.id
WHERE s.auto_rotate_enabled = true
  AND p.enabled = true
  AND s.next_scheduled_rotation IS NOT NULL;

-- View: Rotation statistics per project
CREATE OR REPLACE VIEW v_project_rotation_stats AS
SELECT 
    p.id as project_id,
    p.name as project_name,
    COUNT(DISTINCT s.id) as total_secrets,
    COUNT(DISTINCT CASE WHEN s.auto_rotate_enabled THEN s.id END) as auto_rotated_secrets,
    COUNT(DISTINCT CASE WHEN s.next_scheduled_rotation <= now() AND s.auto_rotate_enabled THEN s.id END) as overdue_rotations,
    COUNT(DISTINCT pol.id) as active_policies,
    MAX(h.created_at) as last_rotation_at,
    COUNT(h.id) as total_rotations_30d
FROM projects p
LEFT JOIN secrets s ON s.project_id = p.id
LEFT JOIN secret_rotation_policies pol ON pol.project_id = p.id AND pol.enabled = true
LEFT JOIN secret_rotation_history h ON h.project_id = p.id AND h.created_at >= now() - interval '30 days'
GROUP BY p.id, p.name;

COMMENT ON VIEW v_secrets_requiring_rotation IS 'Shows all secrets that have rotation scheduled or overdue';
COMMENT ON VIEW v_project_rotation_stats IS 'Rotation statistics summary for each project';

-- ============================================================
-- 10. Comments for Documentation
-- ============================================================
COMMENT ON COLUMN secret_rotation_policies.generation_config IS 'JSON configuration for secret generation: {length: 32, character_set: "alphanumeric", pattern: "^[A-Za-z0-9]+$", lambda_arn: "arn:aws:lambda:...", webhook_url: "https://..."}';
COMMENT ON COLUMN secret_rotation_history.metadata IS 'JSON metadata about the rotation: { duration_ms, webhook_notifications_sent, errors[], warnings[] }';
COMMENT ON COLUMN secret_rotation_policies.approver_roles IS 'Array of roles that can approve rotation: {owner, admin, member}';
