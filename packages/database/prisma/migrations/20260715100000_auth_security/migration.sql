-- Auth Phase 2 is forward-only. Session assurance is durable so an access-token
-- claim cannot elevate a session after MFA is disabled or the session is revoked.
ALTER TABLE sessions
  ADD COLUMN mfa_authenticated_at timestamptz;

ALTER TABLE sessions
  ADD CONSTRAINT sessions_mfa_authenticated_at_check CHECK (
    mfa_authenticated_at IS NULL OR mfa_authenticated_at >= created_at
  );

ALTER TABLE user_mfa_methods
  ADD CONSTRAINT user_mfa_methods_secret_not_empty CHECK (
    secret_ciphertext IS NULL OR octet_length(secret_ciphertext) > 0
  );

ALTER TABLE mfa_recovery_codes
  ADD CONSTRAINT mfa_recovery_codes_hash_sha256_check CHECK (
    code_hash ~ '^[0-9a-f]{64}$'
  );

CREATE UNIQUE INDEX user_mfa_methods_active_totp_uq
  ON user_mfa_methods (user_id)
  WHERE method_type = 'totp' AND revoked_at IS NULL;
