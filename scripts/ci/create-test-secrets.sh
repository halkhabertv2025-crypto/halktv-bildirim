#!/bin/sh
set -eu
directory="${1:-deploy/secrets/ci}"
mkdir -p "$directory"
umask 077

printf '%s' 'ci-only-postgres-password' > "$directory/postgres_password"
printf '%s' 'postgresql://pulse_local:ci-only-postgres-password@postgres:5432/pulse_local' > "$directory/database_url"
printf '%s' 'ci-only-redis-password' > "$directory/redis_password"
printf '%s' 'redis://:ci-only-redis-password@redis:6379' > "$directory/redis_url"
openssl genpkey -algorithm Ed25519 -out "$directory/jwt_private_key" >/dev/null 2>&1
openssl pkey -in "$directory/jwt_private_key" -pubout -out "$directory/jwt_public_key" >/dev/null 2>&1
openssl rand -base64 48 | tr -d '\n' > "$directory/password_pepper"
openssl rand -base64 48 | tr -d '\n' > "$directory/refresh_token_hmac_secret"
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$directory/mfa_encryption_key"
openssl rand -base64 48 | tr -d '\n' > "$directory/mfa_recovery_hmac_secret"
openssl rand -base64 48 | tr -d '\n' > "$directory/api_key_hmac_secret"
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' > "$directory/subscription_encryption_key"
openssl rand -base64 48 | tr -d '\n' > "$directory/notification_event_hmac_secret"
printf '%s' '{"type":"service_account","project_id":"ci-only-no-network"}' > "$directory/firebase_credentials"
printf '%s' 'ci-only-vapid-private-key' > "$directory/vapid_private_key"
printf '%s' 'ci-only-grafana-admin-password' > "$directory/grafana_admin_password"
chmod 400 "$directory"/*
