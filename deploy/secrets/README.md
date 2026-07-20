# Runtime secret files

Create one untracked directory per environment (`staging` and `production`) and
place files with these exact names inside it:

- `postgres_password`, `database_url`
- `redis_password`, `redis_url`
- `jwt_private_key`, `jwt_public_key`
- `password_pepper`, `refresh_token_hmac_secret`
- `mfa_encryption_key`, `mfa_recovery_hmac_secret`
- `api_key_hmac_secret`
- `subscription_encryption_key`, `notification_event_hmac_secret`
- `firebase_credentials`, `vapid_private_key`
- `grafana_admin_password`

Files must be owned by the deployment operator, readable by the container
runtime identity, not writable by group/other, and mounted read-only. Do not put
values, example credentials, certificates, or private keys in this directory in
Git. See `docs/SECRET_ROTATION.md`.
