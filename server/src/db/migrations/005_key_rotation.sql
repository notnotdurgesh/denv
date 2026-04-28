-- ============================================================
-- Migration 005: Key Rotation Framework
-- ============================================================

-- Add key versioning to secrets table
ALTER TABLE secrets ADD COLUMN IF NOT EXISTS key_version INTEGER DEFAULT 1;

-- Add current key version tracking to projects
ALTER TABLE projects ADD COLUMN IF NOT EXISTS current_key_version INTEGER DEFAULT 1;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS key_rotated_at TIMESTAMPTZ;

-- Create key history table for audit trail
CREATE TABLE IF NOT EXISTS project_key_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  encrypted_master_key TEXT NOT NULL, -- PMK encrypted with server root key
  rotated_at TIMESTAMPTZ DEFAULT now(),
  rotated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  UNIQUE (project_id, version)
);

-- Index for fast key version lookup
CREATE INDEX IF NOT EXISTS idx_project_key_history_project_id ON project_key_history (project_id);

-- Add backup codes table for MFA recovery
CREATE TABLE IF NOT EXISTS user_mfa_backup_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL, -- bcrypt hash of backup code
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (user_id, code_hash)
);

CREATE INDEX IF NOT EXISTS idx_user_mfa_backup_codes_user_id ON user_mfa_backup_codes (user_id);

-- Add audit log chaining for integrity
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS prev_hash TEXT;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS entry_hash TEXT;

-- Create index for hash chain verification
CREATE INDEX IF NOT EXISTS idx_audit_logs_entry_hash ON audit_logs (entry_hash);

COMMENT ON TABLE project_key_history IS 'Tracks project master key rotations for decryption of historical secrets';
COMMENT ON TABLE user_mfa_backup_codes IS 'Single-use backup codes for MFA recovery';
