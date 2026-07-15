CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE organization_status AS ENUM ('active', 'suspended', 'archived');
CREATE TYPE user_status AS ENUM ('invited', 'active', 'locked', 'disabled');
CREATE TYPE api_key_status AS ENUM ('active', 'revoked', 'expired');
CREATE TYPE mfa_method_type AS ENUM ('totp', 'webauthn', 'recovery_code');

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(160) NOT NULL,
  slug varchar(80) NOT NULL,
  status organization_status NOT NULL DEFAULT 'active',
  default_timezone varchar(64) NOT NULL DEFAULT 'UTC',
  default_locale varchar(16) NOT NULL DEFAULT 'tr-TR',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT organizations_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT organizations_slug_not_blank CHECK (length(btrim(slug)) > 0),
  CONSTRAINT organizations_timezone_not_blank CHECK (length(btrim(default_timezone)) > 0),
  CONSTRAINT organizations_locale_not_blank CHECK (length(btrim(default_locale)) > 0)
);

CREATE UNIQUE INDEX organizations_slug_uq
  ON organizations (lower(slug))
  WHERE deleted_at IS NULL;
CREATE INDEX organizations_status_idx ON organizations (status);

CREATE TABLE organization_settings (
  organization_id uuid PRIMARY KEY,
  require_mfa_for_admins boolean NOT NULL DEFAULT true,
  require_approval_over_recipient_count integer NOT NULL DEFAULT 50000,
  breaking_news_requires_approval boolean NOT NULL DEFAULT true,
  max_notifications_per_minute integer NOT NULL DEFAULT 10,
  quiet_hours_enabled boolean NOT NULL DEFAULT false,
  quiet_hours_start time,
  quiet_hours_end time,
  retention_delivery_attempt_days integer NOT NULL DEFAULT 90,
  retention_event_days integer NOT NULL DEFAULT 365,
  retention_audit_days integer NOT NULL DEFAULT 730,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_settings_org_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
  CONSTRAINT organization_settings_recipient_count_check
    CHECK (require_approval_over_recipient_count >= 0),
  CONSTRAINT organization_settings_rate_check CHECK (max_notifications_per_minute > 0),
  CONSTRAINT organization_settings_retention_check CHECK (
    retention_delivery_attempt_days > 0
    AND retention_event_days > 0
    AND retention_audit_days > 0
  ),
  CONSTRAINT organization_settings_version_check CHECK (version > 0),
  CONSTRAINT organization_settings_quiet_hours_pair_check CHECK (
    (quiet_hours_start IS NULL AND quiet_hours_end IS NULL)
    OR (quiet_hours_start IS NOT NULL AND quiet_hours_end IS NOT NULL)
  )
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  email citext NOT NULL,
  display_name varchar(160) NOT NULL,
  password_hash varchar(255),
  status user_status NOT NULL DEFAULT 'invited',
  email_verified_at timestamptz,
  last_login_at timestamptz,
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  password_changed_at timestamptz,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT users_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT users_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT users_email_not_blank CHECK (length(btrim(email::text)) > 0),
  CONSTRAINT users_display_name_not_blank CHECK (length(btrim(display_name)) > 0),
  CONSTRAINT users_failed_login_count_check CHECK (failed_login_count >= 0)
);

CREATE UNIQUE INDEX users_org_email_uq
  ON users (organization_id, email)
  WHERE deleted_at IS NULL;
CREATE INDEX users_org_status_idx
  ON users (organization_id, status)
  WHERE deleted_at IS NULL;
CREATE INDEX users_last_login_idx ON users (organization_id, last_login_at DESC);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name varchar(80) NOT NULL,
  slug varchar(80) NOT NULL,
  description varchar(500),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT roles_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT roles_slug_not_blank CHECK (length(btrim(slug)) > 0)
);

CREATE UNIQUE INDEX roles_org_slug_uq ON roles (organization_id, lower(slug));

CREATE TABLE permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(120) NOT NULL,
  description varchar(500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permissions_code_not_blank CHECK (length(btrim(code)) > 0)
);

CREATE UNIQUE INDEX permissions_code_uq ON permissions (code);

CREATE TABLE role_permissions (
  role_id uuid NOT NULL,
  permission_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT role_permissions_pkey PRIMARY KEY (role_id, permission_id),
  CONSTRAINT role_permissions_role_fk
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  CONSTRAINT role_permissions_permission_fk
    FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE RESTRICT
);

CREATE TABLE user_roles (
  user_id uuid NOT NULL,
  role_id uuid NOT NULL,
  assigned_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_roles_pkey PRIMARY KEY (user_id, role_id),
  CONSTRAINT user_roles_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT user_roles_role_fk
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  CONSTRAINT user_roles_assigned_by_fk
    FOREIGN KEY (assigned_by_user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE user_mfa_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  method_type mfa_method_type NOT NULL,
  label varchar(120),
  secret_ciphertext bytea,
  credential_id bytea,
  public_key bytea,
  sign_count bigint,
  is_primary boolean NOT NULL DEFAULT false,
  verified_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT user_mfa_methods_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT user_mfa_methods_sign_count_check CHECK (sign_count IS NULL OR sign_count >= 0),
  CONSTRAINT user_mfa_methods_payload_check CHECK (
    (method_type = 'totp' AND secret_ciphertext IS NOT NULL
      AND credential_id IS NULL AND public_key IS NULL AND sign_count IS NULL)
    OR
    (method_type = 'webauthn' AND secret_ciphertext IS NULL
      AND credential_id IS NOT NULL AND public_key IS NOT NULL AND sign_count IS NOT NULL)
    OR
    (method_type = 'recovery_code' AND secret_ciphertext IS NULL
      AND credential_id IS NULL AND public_key IS NULL AND sign_count IS NULL)
  )
);

CREATE INDEX user_mfa_methods_user_idx
  ON user_mfa_methods (user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  code_hash varchar(255) NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mfa_recovery_codes_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT mfa_recovery_codes_hash_not_blank CHECK (length(btrim(code_hash)) > 0)
);

CREATE UNIQUE INDEX mfa_recovery_codes_hash_uq ON mfa_recovery_codes (code_hash);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  refresh_token_hash varchar(255) NOT NULL,
  family_id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_agent varchar(1024),
  ip_address inet,
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoke_reason varchar(255),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sessions_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT sessions_refresh_hash_not_blank CHECK (length(btrim(refresh_token_hash)) > 0),
  CONSTRAINT sessions_expiry_check CHECK (expires_at > created_at)
);

CREATE UNIQUE INDEX sessions_refresh_hash_uq ON sessions (refresh_token_hash);
CREATE INDEX sessions_user_active_idx
  ON sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;
CREATE INDEX sessions_family_idx ON sessions (family_id);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name varchar(160) NOT NULL,
  key_prefix varchar(16) NOT NULL,
  key_hash varchar(255) NOT NULL,
  status api_key_status NOT NULL DEFAULT 'active',
  scopes text[] NOT NULL,
  allowed_ips inet[] NOT NULL DEFAULT '{}',
  expires_at timestamptz,
  last_used_at timestamptz,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  deleted_at timestamptz,
  CONSTRAINT api_keys_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT api_keys_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT api_keys_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT api_keys_prefix_not_blank CHECK (length(btrim(key_prefix)) > 0),
  CONSTRAINT api_keys_hash_not_blank CHECK (length(btrim(key_hash)) > 0),
  CONSTRAINT api_keys_scopes_not_empty CHECK (cardinality(scopes) > 0)
);

CREATE UNIQUE INDEX api_keys_hash_uq ON api_keys (key_hash);
CREATE INDEX api_keys_org_status_idx
  ON api_keys (organization_id, status)
  WHERE deleted_at IS NULL;

CREATE TABLE ip_allowlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  cidr cidr NOT NULL,
  description varchar(255),
  applies_to_admin boolean NOT NULL DEFAULT false,
  applies_to_api boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ip_allowlist_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT ip_allowlist_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT ip_allowlist_scope_check CHECK (applies_to_admin OR applies_to_api),
  CONSTRAINT ip_allowlist_org_cidr_uq UNIQUE (organization_id, cidr)
);
