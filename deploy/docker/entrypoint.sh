#!/bin/sh
set -eu
umask 077

load_secret() {
  variable="$1"
  file_variable="${variable}_FILE"
  eval "path=\${$file_variable:-}"
  if [ -z "$path" ]; then
    return
  fi
  if [ ! -f "$path" ]; then
    echo "Required secret file for $variable is unavailable." >&2
    exit 1
  fi
  permissions="$(stat -c '%a' "$path")"
  case "$permissions" in
    *[2367][2367]|*[2367]) echo "Secret file for $variable is writable or executable by group/other." >&2; exit 1 ;;
  esac
  value="$(cat "$path")"
  if [ -z "$value" ]; then
    echo "Required secret file for $variable is empty." >&2
    exit 1
  fi
  export "$variable=$value"
  unset "$file_variable"
}

for variable in \
  DATABASE_URL REDIS_URL PASSWORD_PEPPER REFRESH_TOKEN_HMAC_SECRET \
  MFA_ENCRYPTION_KEY MFA_RECOVERY_HMAC_SECRET API_KEY_HMAC_SECRET \
  SUBSCRIPTION_ENCRYPTION_KEY NOTIFICATION_EVENT_HMAC_SECRET
do
  load_secret "$variable"
done

exec "$@"
