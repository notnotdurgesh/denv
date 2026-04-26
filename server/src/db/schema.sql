-- ============================================================
-- DenV V3.5 Schema - Professional Identity & Access
-- ============================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Users
CREATE TABLE IF NOT EXISTS users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    public_key    TEXT,
    encrypted_private_key TEXT,
    is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
    totp_secret   TEXT,
    mfa_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
    is_new_user   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ DEFAULT now()
);

-- Organizations
CREATE TABLE IF NOT EXISTS organizations (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT NOT NULL,
    created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ DEFAULT now()
);

-- Organization Members (with roles)
CREATE TABLE IF NOT EXISTS organization_members (
    org_id    UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role      TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    created_at TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (org_id, user_id)
);

-- Access Presets (Team Tags)
CREATE TABLE IF NOT EXISTS access_presets (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT NOT NULL UNIQUE,
    environments TEXT[] NOT NULL,
    description TEXT,
    created_at  TIMESTAMPTZ DEFAULT now()
);

-- User Assets (PEM files, VPN configs, SSH keys assigned to specific users)
CREATE TABLE IF NOT EXISTS user_assets (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            TEXT NOT NULL, -- e.g. "Rick's Production SSH Key"
    type            TEXT NOT NULL DEFAULT 'file' CHECK (type IN ('file', 'vpn', 'ssh', 'other')),
    encrypted_value JSONB NOT NULL,       -- { iv, content, tag }
    metadata        JSONB DEFAULT '{}',   -- { filename, size, mime, expires }
    issued_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ DEFAULT now(),
    updated_at      TIMESTAMPTZ DEFAULT now()
);

-- Sessions
CREATE TABLE IF NOT EXISTS user_sessions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,
    expires_at  TIMESTAMPTZ NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions (expires_at);

-- Projects
CREATE TABLE IF NOT EXISTS projects (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name         TEXT NOT NULL,
    description  TEXT,
    github_repo  TEXT,
    project_key  TEXT NOT NULL UNIQUE,
    offline_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    key_rotation_required BOOLEAN NOT NULL DEFAULT FALSE,
    org_id       UUID REFERENCES organizations(id) ON DELETE CASCADE,
    created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ DEFAULT now()
);

-- Project Members
CREATE TABLE IF NOT EXISTS project_members (
    project_id    UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    environments  TEXT[] NOT NULL DEFAULT '{}',
    preset_name   TEXT,
    encrypted_project_key TEXT,
    expires_at    TIMESTAMPTZ,
    last_active_at TIMESTAMPTZ,
    created_at    TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (project_id, user_id)
);

-- Project Secrets
CREATE TABLE IF NOT EXISTS secrets (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id         UUID REFERENCES users(id) ON DELETE CASCADE,
    environment     TEXT NOT NULL CHECK (environment IN ('dev', 'staging', 'prod')),
    branch          TEXT, -- Git branch for branch-specific secrets (e.g., 'main', 'feature/xyz', 'pr-123')
    type            TEXT NOT NULL DEFAULT 'env' CHECK (type IN ('env', 'file')),
    key             TEXT NOT NULL,
    encrypted_value JSONB NOT NULL,
    metadata        JSONB DEFAULT '{}',
    can_view        BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at      TIMESTAMPTZ,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ DEFAULT now(),
    updated_at      TIMESTAMPTZ DEFAULT now(),
    UNIQUE (project_id, environment, branch, key, user_id) 
);

-- Secret Templates (pre-defined templates for common secret types)
CREATE TABLE IF NOT EXISTS secret_templates (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    description     TEXT,
    template_data   JSONB NOT NULL, -- Template structure with placeholder keys
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ DEFAULT now(),
    updated_at      TIMESTAMPTZ DEFAULT now(),
    UNIQUE (project_id, name)
);

-- Secret Access Requests (workflow for requesting secret access)
CREATE TABLE IF NOT EXISTS secret_access_requests (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    secret_id       UUID REFERENCES secrets(id) ON DELETE CASCADE,
    requester_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    approver_id     UUID REFERENCES users(id) ON DELETE SET NULL,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
    reason          TEXT, -- Reason for request or denial
    environment     TEXT NOT NULL,
    branch          TEXT,
    requested_at    TIMESTAMPTZ DEFAULT now(),
    reviewed_at     TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ, -- Request expiration
    access_expires_at TIMESTAMPTZ, -- Just-in-time access expiration
    UNIQUE (project_id, secret_id, requester_id, status)
);

-- Project IP Allowlist (MongoDB-style IP whitelisting)
CREATE TABLE IF NOT EXISTS project_ip_allowlist (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    ip_address  TEXT NOT NULL,
    ip_range    TEXT NOT NULL, -- CIDR notation (e.g., '192.168.1.0/24')
    description TEXT,
    created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ DEFAULT now(),
    UNIQUE (project_id, ip_address)
);

-- Secret Grants (E2EE)
CREATE TABLE IF NOT EXISTS secret_grants (
    secret_id UUID NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    encrypted_secret_key TEXT NOT NULL,
    can_read BOOLEAN NOT NULL DEFAULT TRUE,
    can_write BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (secret_id, user_id)
);

-- Secret Version History
CREATE TABLE IF NOT EXISTS secret_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    secret_id UUID NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    encrypted_value JSONB NOT NULL,
    metadata JSONB DEFAULT '{}',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (secret_id, version_number)
);

-- Secret Access Logs (Granular Permission Auditing)
CREATE TABLE IF NOT EXISTS secret_access_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    secret_id UUID NOT NULL REFERENCES secrets(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    access_type TEXT NOT NULL CHECK (access_type IN ('read', 'write', 'delete', 'rollback')),
    ip_address TEXT,
    user_agent TEXT,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_secrets_expires_at ON secrets (expires_at);
CREATE INDEX IF NOT EXISTS idx_secrets_branch ON secrets (branch) WHERE branch IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_secret_templates_project_id ON secret_templates (project_id);
CREATE INDEX IF NOT EXISTS idx_secret_access_requests_project_id ON secret_access_requests (project_id);
CREATE INDEX IF NOT EXISTS idx_secret_access_requests_requester_id ON secret_access_requests (requester_id);
CREATE INDEX IF NOT EXISTS idx_secret_access_requests_status ON secret_access_requests (status);

-- Access Reviews (periodic access certification workflows)
CREATE TABLE IF NOT EXISTS access_reviews (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    description     TEXT,
    review_type     TEXT NOT NULL DEFAULT 'quarterly' CHECK (review_type IN ('quarterly', 'annual', 'ad-hoc', 'onboarding', 'offboarding')),
    environments    TEXT[] DEFAULT ARRAY['dev', 'staging', 'prod'],
    reviewer_ids    UUID[] DEFAULT ARRAY[]::UUID[],
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled')),
    findings        TEXT,
    recommendations TEXT,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ DEFAULT now(),
    completed_at    TIMESTAMPTZ,
    completed_by    UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_access_reviews_project_id ON access_reviews (project_id);
CREATE INDEX IF NOT EXISTS idx_access_reviews_status ON access_reviews (status);
CREATE INDEX IF NOT EXISTS idx_secret_versions_secret_id ON secret_versions (secret_id);
CREATE INDEX IF NOT EXISTS idx_secret_versions_created_at ON secret_versions (created_at);
CREATE INDEX IF NOT EXISTS idx_secret_access_logs_secret_id ON secret_access_logs (secret_id);
CREATE INDEX IF NOT EXISTS idx_secret_access_logs_user_id ON secret_access_logs (user_id);
CREATE INDEX IF NOT EXISTS idx_secret_access_logs_created_at ON secret_access_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_project_ip_allowlist_project_id ON project_ip_allowlist (project_id);
CREATE INDEX IF NOT EXISTS idx_project_ip_allowlist_ip_address ON project_ip_allowlist (ip_address);

-- Webhooks
CREATE TABLE IF NOT EXISTS webhooks (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ DEFAULT now()
);

-- Audit logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID REFERENCES users(id) ON DELETE SET NULL,
    project_id  UUID REFERENCES projects(id) ON DELETE SET NULL,
    action      TEXT NOT NULL,
    details     TEXT,
    metadata    JSONB,
    created_at  TIMESTAMPTZ DEFAULT now()
);

-- Email tracking
CREATE TABLE IF NOT EXISTS email_logs (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sent_by     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_email    TEXT NOT NULL,
    subject     TEXT NOT NULL,
    template    TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'rate_limited')),
    error_message TEXT,
    metadata    JSONB DEFAULT '{}',
    created_at  TIMESTAMPTZ DEFAULT now(),
    sent_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_email_logs_sent_by ON email_logs (sent_by);
CREATE INDEX IF NOT EXISTS idx_email_logs_to_email ON email_logs (to_email);
CREATE INDEX IF NOT EXISTS idx_email_logs_created_at ON email_logs (created_at);

-- Organization invitations
CREATE TABLE IF NOT EXISTS invitations (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    invited_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invited_email TEXT NOT NULL,
    role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin', 'owner')),
    message     TEXT,
    status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'expired')),
    token       TEXT NOT NULL UNIQUE,
    expires_at  TIMESTAMPTZ NOT NULL,
    accepted_at TIMESTAMPTZ,
    declined_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invitations_org_id ON invitations (org_id);
CREATE INDEX IF NOT EXISTS idx_invitations_invited_by ON invitations (invited_by);
CREATE INDEX IF NOT EXISTS idx_invitations_invited_email ON invitations (invited_email);
CREATE INDEX IF NOT EXISTS idx_invitations_status ON invitations (status);
CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations (token);
CREATE INDEX IF NOT EXISTS idx_invitations_expires_at ON invitations (expires_at);
