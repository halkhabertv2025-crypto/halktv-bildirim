#!/bin/sh
set -eu
password_file="${REDIS_PASSWORD_FILE:-/run/secrets/redis_password}"
if [ ! -r "$password_file" ]; then
  echo "Redis password file is unavailable." >&2
  exit 1
fi
password="$(cat "$password_file")"
if [ -z "$password" ]; then
  echo "Redis password file is empty." >&2
  exit 1
fi
exec redis-server --appendonly yes --maxmemory-policy noeviction --requirepass "$password"
