# DATABASE.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Status:** Approved for initial implementation  
**Database:** PostgreSQL 16+  
**ORM:** Prisma  
**Primary key strategy:** UUID v7 where available, otherwise UUID v4  
**Default timezone:** UTC  
**Application timezone:** Europe/Istanbul  
**Encoding:** UTF-8  
**Naming convention:** `snake_case` in PostgreSQL, `camelCase` in application code

---

## 1. Purpose

This document defines the complete relational data model for the HalkTV Notification Platform.

The model supports:

- Web Push subscriptions
- Android and iOS device tokens through Firebase Cloud Messaging
- Notification drafting, approval, scheduling and sending
- Audience segmentation
- Topic subscriptions
- Delivery attempts and provider responses
- Click and open analytics
- Authentication, authorization and MFA
- API keys and CMS integrations
- Immutable audit logs
- Idempotent notification creation
- Queue recovery and dead-letter handling
- Single-organization deployment with multi-organization readiness

The database is the source of truth for configuration, audience, notification state and audit history.

Redis and BullMQ are not sources of truth. Queue jobs must always be recoverable from PostgreSQL.

---

## 2. Design Principles

### 2.1 PostgreSQL is authoritative

Redis may cache counts, sessions and queue jobs, but durable state must exist in PostgreSQL.

### 2.2 Soft delete is selective

Soft delete is used only where historical references must remain:

- users
- api_keys
- devices
- segments
- templates
- webhook_endpoints

Delivery and audit records are never soft-deleted by application users.

### 2.3 Secrets are not stored as plaintext

The following values must never be stored as plaintext:

- passwords
- refresh tokens
- API keys
- Firebase service account JSON
- VAPID private key
- webhook signing secrets
- TOTP secrets

Only hashes, encrypted ciphertext or external secret references may be stored.

### 2.4 Append-only operational history

The following tables are append-only except for retention jobs:

- audit_logs
- delivery_attempts
- notification_events
- webhook_deliveries
- outbox_events
- dead_letter_items

### 2.5 UTC everywhere

All timestamps are stored as `timestamptz` in UTC.

Timezone conversion is performed at the API or UI boundary.

### 2.6 High-volume tables are partition-ready

The following tables must be designed for monthly range partitioning:

- delivery_attempts
- notification_events
- audit_logs
- webhook_deliveries
- outbox_events

Initial deployment may use normal tables. Partitioning becomes mandatory when any table exceeds 50 million rows.

---

## 3. Extensions

Recommended PostgreSQL extensions:

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

Optional:

```sql
CREATE EXTENSION IF NOT EXISTS uuid_ossp;
```

`pgcrypto` is preferred for UUID and cryptographic helpers.

---

## 4. Shared Conventions

### 4.1 Common columns

Most mutable business tables include:

```sql
id uuid PRIMARY KEY
created_at timestamptz NOT NULL DEFAULT now()
updated_at timestamptz NOT NULL DEFAULT now()
```

Soft-deletable tables additionally include:

```sql
deleted_at timestamptz NULL
```

### 4.2 Optimistic locking

Mutable high-risk entities include:

```sql
version integer NOT NULL DEFAULT 1
```

This applies to:

- notifications
- segments
- organization_settings
- provider_configs

The API must update using:

```sql
WHERE id = $id AND version = $expected_version
```

and increment `version`.

### 4.3 JSON usage

`jsonb` is allowed only for:

- extensible provider payloads
- segment rule trees
- notification custom data
- event metadata
- immutable request snapshots

Frequently filtered attributes must be normal columns.

### 4.4 Identifier lengths

- Slugs: maximum 80 characters
- Names: maximum 160 characters
- Notification title: maximum 160 characters
- Notification body: maximum 500 characters
- URLs: maximum 2048 characters
- External IDs: maximum 190 characters
- User agent: maximum 1024 characters

---

## 5. Enumerations

```sql
CREATE TYPE organization_status AS ENUM (
  'active',
  'suspended',
  'archived'
);

CREATE TYPE user_status AS ENUM (
  'invited',
  'active',
  'locked',
  'disabled'
);

CREATE TYPE platform_type AS ENUM (
  'web',
  'android',
  'ios'
);

CREATE TYPE subscription_status AS ENUM (
  'active',
  'unsubscribed',
  'invalid',
  'expired',
  'blocked'
);

CREATE TYPE notification_status AS ENUM (
  'draft',
  'pending_approval',
  'approved',
  'scheduled',
  'queued',
  'sending',
  'completed',
  'partially_failed',
  'failed',
  'cancelled'
);

CREATE TYPE notification_priority AS ENUM (
  'low',
  'normal',
  'high',
  'breaking'
);

CREATE TYPE target_type AS ENUM (
  'all',
  'platform',
  'topic',
  'segment',
  'device',
  'external_user',
  'test_group'
);

CREATE TYPE job_status AS ENUM (
  'pending',
  'queued',
  'processing',
  'completed',
  'failed',
  'cancelled'
);

CREATE TYPE delivery_status AS ENUM (
  'pending',
  'accepted',
  'delivered',
  'failed',
  'invalid_token',
  'unsubscribed',
  'throttled',
  'expired',
  'unknown'
);

CREATE TYPE event_type AS ENUM (
  'sent',
  'accepted',
  'delivered',
  'displayed',
  'opened',
  'clicked',
  'dismissed',
  'failed',
  'unsubscribed'
);

CREATE TYPE provider_type AS ENUM (
  'fcm',
  'web_push'
);

CREATE TYPE api_key_status AS ENUM (
  'active',
  'revoked',
  'expired'
);

CREATE TYPE webhook_delivery_status AS ENUM (
  'pending',
  'success',
  'failed',
  'abandoned'
);

CREATE TYPE approval_status AS ENUM (
  'pending',
  'approved',
  'rejected',
  'cancelled'
);

CREATE TYPE mfa_method_type AS ENUM (
  'totp',
  'webauthn',
  'recovery_code'
);

CREATE TYPE device_environment AS ENUM (
  'production',
  'staging',
  'development'
);

CREATE TYPE template_status AS ENUM (
  'active',
  'archived'
);
```

---

# 6. Core Organization Tables

## 6.1 `organizations`

Represents a logical workspace. Initial HalkTV deployment uses one row.

| Column           | Type                | Null | Default           | Notes           |
| ---------------- | ------------------- | ---: | ----------------- | --------------- |
| id               | uuid                |   No | gen_random_uuid() | Primary key     |
| name             | varchar(160)        |   No | —                 | Display name    |
| slug             | varchar(80)         |   No | —                 | Globally unique |
| status           | organization_status |   No | active            | Workspace state |
| default_timezone | varchar(64)         |   No | UTC               | IANA timezone   |
| default_locale   | varchar(16)         |   No | tr-TR             | Default locale  |
| created_at       | timestamptz         |   No | now()             |                 |
| updated_at       | timestamptz         |   No | now()             |                 |
| deleted_at       | timestamptz         |  Yes | null              | Reserved        |

Constraints and indexes:

```sql
CREATE UNIQUE INDEX organizations_slug_uq
  ON organizations (lower(slug))
  WHERE deleted_at IS NULL;

CREATE INDEX organizations_status_idx
  ON organizations (status);
```

---

## 6.2 `organization_settings`

One-to-one settings row.

| Column                                | Type        | Null | Default | Notes           |
| ------------------------------------- | ----------- | ---: | ------- | --------------- |
| organization_id                       | uuid        |   No | —       | PK and FK       |
| require_mfa_for_admins                | boolean     |   No | true    |                 |
| require_approval_over_recipient_count | integer     |   No | 50000   |                 |
| breaking_news_requires_approval       | boolean     |   No | true    |                 |
| max_notifications_per_minute          | integer     |   No | 10      |                 |
| quiet_hours_enabled                   | boolean     |   No | false   |                 |
| quiet_hours_start                     | time        |  Yes | null    | Local org time  |
| quiet_hours_end                       | time        |  Yes | null    | Local org time  |
| retention_delivery_attempt_days       | integer     |   No | 90      |                 |
| retention_event_days                  | integer     |   No | 365     |                 |
| retention_audit_days                  | integer     |   No | 730     |                 |
| version                               | integer     |   No | 1       | Optimistic lock |
| created_at                            | timestamptz |   No | now()   |                 |
| updated_at                            | timestamptz |   No | now()   |                 |

```sql
ALTER TABLE organization_settings
  ADD CONSTRAINT organization_settings_org_fk
  FOREIGN KEY (organization_id)
  REFERENCES organizations(id)
  ON DELETE CASCADE;
```

---

# 7. Authentication and Authorization

## 7.1 `users`

Administrative users of the platform.

| Column              | Type         | Null | Default           | Notes          |
| ------------------- | ------------ | ---: | ----------------- | -------------- |
| id                  | uuid         |   No | gen_random_uuid() | PK             |
| organization_id     | uuid         |   No | —                 | FK             |
| email               | citext       |   No | —                 | Unique per org |
| display_name        | varchar(160) |   No | —                 |                |
| password_hash       | varchar(255) |  Yes | null              | Argon2id       |
| status              | user_status  |   No | invited           |                |
| email_verified_at   | timestamptz  |  Yes | null              |                |
| last_login_at       | timestamptz  |  Yes | null              |                |
| failed_login_count  | integer      |   No | 0                 |                |
| locked_until        | timestamptz  |  Yes | null              |                |
| password_changed_at | timestamptz  |  Yes | null              |                |
| created_by_user_id  | uuid         |  Yes | null              | Self FK        |
| created_at          | timestamptz  |   No | now()             |                |
| updated_at          | timestamptz  |   No | now()             |                |
| deleted_at          | timestamptz  |  Yes | null              |                |

```sql
CREATE UNIQUE INDEX users_org_email_uq
  ON users (organization_id, email)
  WHERE deleted_at IS NULL;

CREATE INDEX users_org_status_idx
  ON users (organization_id, status)
  WHERE deleted_at IS NULL;

CREATE INDEX users_last_login_idx
  ON users (organization_id, last_login_at DESC);
```

Rules:

- Password hashes use Argon2id.
- Email is normalized by `citext`.
- Deleted users cannot authenticate.
- Hard deletion is prohibited while audit references exist.

---

## 7.2 `roles`

| Column          | Type         | Null | Default           | Notes         |
| --------------- | ------------ | ---: | ----------------- | ------------- |
| id              | uuid         |   No | gen_random_uuid() | PK            |
| organization_id | uuid         |   No | —                 | FK            |
| name            | varchar(80)  |   No | —                 |               |
| slug            | varchar(80)  |   No | —                 |               |
| description     | varchar(500) |  Yes | null              |               |
| is_system       | boolean      |   No | false             | Cannot delete |
| created_at      | timestamptz  |   No | now()             |               |
| updated_at      | timestamptz  |   No | now()             |               |

Default roles:

- `owner`
- `admin`
- `editor`
- `approver`
- `viewer`
- `api_operator`

```sql
CREATE UNIQUE INDEX roles_org_slug_uq
  ON roles (organization_id, lower(slug));
```

---

## 7.3 `permissions`

Global catalog of permissions.

| Column      | Type         | Null | Default           |
| ----------- | ------------ | ---: | ----------------- |
| id          | uuid         |   No | gen_random_uuid() |
| code        | varchar(120) |   No | —                 |
| description | varchar(500) |  Yes | null              |
| created_at  | timestamptz  |   No | now()             |

Examples:

- `notifications.read`
- `notifications.create`
- `notifications.approve`
- `notifications.send`
- `notifications.cancel`
- `segments.manage`
- `devices.read`
- `users.manage`
- `settings.manage`
- `audit.read`
- `api_keys.manage`

```sql
CREATE UNIQUE INDEX permissions_code_uq
  ON permissions (code);
```

---

## 7.4 `role_permissions`

| Column        | Type        | Null |
| ------------- | ----------- | ---: |
| role_id       | uuid        |   No |
| permission_id | uuid        |   No |
| created_at    | timestamptz |   No |

Primary key:

```sql
PRIMARY KEY (role_id, permission_id)
```

Delete behavior:

- Role deletion: cascade
- Permission deletion: restrict

---

## 7.5 `user_roles`

| Column              | Type        | Null |
| ------------------- | ----------- | ---: |
| user_id             | uuid        |   No |
| role_id             | uuid        |   No |
| assigned_by_user_id | uuid        |  Yes |
| created_at          | timestamptz |   No |

Primary key:

```sql
PRIMARY KEY (user_id, role_id)
```

---

## 7.6 `user_mfa_methods`

| Column            | Type            | Null | Notes                 |
| ----------------- | --------------- | ---: | --------------------- |
| id                | uuid            |   No | PK                    |
| user_id           | uuid            |   No | FK                    |
| method_type       | mfa_method_type |   No |                       |
| label             | varchar(120)    |  Yes | Device label          |
| secret_ciphertext | bytea           |  Yes | Encrypted TOTP secret |
| credential_id     | bytea           |  Yes | WebAuthn              |
| public_key        | bytea           |  Yes | WebAuthn              |
| sign_count        | bigint          |  Yes | WebAuthn              |
| is_primary        | boolean         |   No |                       |
| verified_at       | timestamptz     |  Yes |                       |
| last_used_at      | timestamptz     |  Yes |                       |
| created_at        | timestamptz     |   No |                       |
| revoked_at        | timestamptz     |  Yes |                       |

```sql
CREATE INDEX user_mfa_methods_user_idx
  ON user_mfa_methods (user_id)
  WHERE revoked_at IS NULL;
```

Recovery codes should be stored in a separate hashed table.

---

## 7.7 `mfa_recovery_codes`

| Column     | Type         | Null |
| ---------- | ------------ | ---: |
| id         | uuid         |   No |
| user_id    | uuid         |   No |
| code_hash  | varchar(255) |   No |
| used_at    | timestamptz  |  Yes |
| created_at | timestamptz  |   No |

```sql
CREATE UNIQUE INDEX mfa_recovery_codes_hash_uq
  ON mfa_recovery_codes (code_hash);
```

---

## 7.8 `sessions`

Stores refresh-token sessions.

| Column             | Type          | Null | Notes           |
| ------------------ | ------------- | ---: | --------------- |
| id                 | uuid          |   No | Session ID      |
| user_id            | uuid          |   No | FK              |
| refresh_token_hash | varchar(255)  |   No | Never plaintext |
| family_id          | uuid          |   No | Rotation family |
| user_agent         | varchar(1024) |  Yes |                 |
| ip_address         | inet          |  Yes |                 |
| expires_at         | timestamptz   |   No |                 |
| last_used_at       | timestamptz   |  Yes |                 |
| revoked_at         | timestamptz   |  Yes |                 |
| revoke_reason      | varchar(255)  |  Yes |                 |
| created_at         | timestamptz   |   No |                 |

```sql
CREATE UNIQUE INDEX sessions_refresh_hash_uq
  ON sessions (refresh_token_hash);

CREATE INDEX sessions_user_active_idx
  ON sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX sessions_family_idx
  ON sessions (family_id);
```

Refresh-token reuse must revoke the entire family.

---

## 7.9 `api_keys`

For CMS and server-to-server integrations.

| Column             | Type           | Null | Notes                    |
| ------------------ | -------------- | ---: | ------------------------ |
| id                 | uuid           |   No | PK                       |
| organization_id    | uuid           |   No |                          |
| name               | varchar(160)   |   No |                          |
| key_prefix         | varchar(16)    |   No | Display-safe             |
| key_hash           | varchar(255)   |   No | Argon2id or SHA-256 HMAC |
| status             | api_key_status |   No |                          |
| scopes             | text[]         |   No |                          |
| allowed_ips        | inet[]         |  Yes |                          |
| expires_at         | timestamptz    |  Yes |                          |
| last_used_at       | timestamptz    |  Yes |                          |
| created_by_user_id | uuid           |   No |                          |
| created_at         | timestamptz    |   No |                          |
| revoked_at         | timestamptz    |  Yes |                          |
| deleted_at         | timestamptz    |  Yes |                          |

```sql
CREATE UNIQUE INDEX api_keys_hash_uq
  ON api_keys (key_hash);

CREATE INDEX api_keys_org_status_idx
  ON api_keys (organization_id, status)
  WHERE deleted_at IS NULL;
```

---

## 7.10 `ip_allowlist_entries`

| Column             | Type         | Null |
| ------------------ | ------------ | ---: |
| id                 | uuid         |   No |
| organization_id    | uuid         |   No |
| cidr               | cidr         |   No |
| description        | varchar(255) |  Yes |
| applies_to_admin   | boolean      |   No |
| applies_to_api     | boolean      |   No |
| enabled            | boolean      |   No |
| created_by_user_id | uuid         |   No |
| created_at         | timestamptz  |   No |
| updated_at         | timestamptz  |   No |

```sql
CREATE UNIQUE INDEX ip_allowlist_org_cidr_uq
  ON ip_allowlist_entries (organization_id, cidr);
```

---

# 8. Provider Configuration

## 8.1 `provider_configs`

Configuration metadata only. Secret values must be external.

| Column             | Type               | Null | Notes               |
| ------------------ | ------------------ | ---: | ------------------- |
| id                 | uuid               |   No | PK                  |
| organization_id    | uuid               |   No |                     |
| provider           | provider_type      |   No |                     |
| name               | varchar(160)       |   No |                     |
| environment        | device_environment |   No |                     |
| enabled            | boolean            |   No |                     |
| project_identifier | varchar(255)       |  Yes | Firebase project ID |
| public_key         | text               |  Yes | VAPID public key    |
| secret_reference   | varchar(500)       |  Yes | Vault/KMS/env ref   |
| config             | jsonb              |   No | Non-secret settings |
| version            | integer            |   No |                     |
| created_at         | timestamptz        |   No |                     |
| updated_at         | timestamptz        |   No |                     |
| deleted_at         | timestamptz        |  Yes |                     |

```sql
CREATE UNIQUE INDEX provider_configs_org_provider_env_uq
  ON provider_configs (organization_id, provider, environment)
  WHERE deleted_at IS NULL;

CREATE INDEX provider_configs_enabled_idx
  ON provider_configs (organization_id, enabled)
  WHERE deleted_at IS NULL;
```

---

# 9. Audience and Device Tables

## 9.1 `external_users`

Optional logical user identity. A person may own multiple devices.

| Column          | Type         | Null | Notes              |
| --------------- | ------------ | ---: | ------------------ |
| id              | uuid         |   No | PK                 |
| organization_id | uuid         |   No |                    |
| external_id     | varchar(190) |   No | CMS/member ID      |
| locale          | varchar(16)  |  Yes |                    |
| country_code    | char(2)      |  Yes | ISO 3166-1 alpha-2 |
| city            | varchar(120) |  Yes |                    |
| attributes      | jsonb        |   No | Custom traits      |
| first_seen_at   | timestamptz  |   No |                    |
| last_seen_at    | timestamptz  |   No |                    |
| created_at      | timestamptz  |   No |                    |
| updated_at      | timestamptz  |   No |                    |
| deleted_at      | timestamptz  |  Yes |                    |

```sql
CREATE UNIQUE INDEX external_users_org_external_uq
  ON external_users (organization_id, external_id)
  WHERE deleted_at IS NULL;

CREATE INDEX external_users_attributes_gin
  ON external_users USING gin (attributes);
```

Do not store sensitive profile data unless explicitly required.

---

## 9.2 `devices`

Represents an installation or browser profile.

| Column           | Type               | Null | Notes                      |
| ---------------- | ------------------ | ---: | -------------------------- |
| id               | uuid               |   No | PK                         |
| organization_id  | uuid               |   No |                            |
| external_user_id | uuid               |  Yes |                            |
| platform         | platform_type      |   No |                            |
| environment      | device_environment |   No |                            |
| installation_id  | varchar(190)       |   No | Client-generated stable ID |
| app_version      | varchar(64)        |  Yes |                            |
| sdk_version      | varchar(64)        |  Yes |                            |
| os_name          | varchar(64)        |  Yes |                            |
| os_version       | varchar(64)        |  Yes |                            |
| browser_name     | varchar(64)        |  Yes |                            |
| browser_version  | varchar(64)        |  Yes |                            |
| device_model     | varchar(160)       |  Yes |                            |
| locale           | varchar(16)        |  Yes |                            |
| timezone         | varchar(64)        |  Yes |                            |
| country_code     | char(2)            |  Yes |                            |
| ip_address       | inet               |  Yes | Latest known               |
| user_agent       | varchar(1024)      |  Yes |                            |
| first_seen_at    | timestamptz        |   No |                            |
| last_seen_at     | timestamptz        |   No |                            |
| deleted_at       | timestamptz        |  Yes |                            |

```sql
CREATE UNIQUE INDEX devices_org_installation_uq
  ON devices (organization_id, installation_id)
  WHERE deleted_at IS NULL;

CREATE INDEX devices_org_platform_idx
  ON devices (organization_id, platform)
  WHERE deleted_at IS NULL;

CREATE INDEX devices_external_user_idx
  ON devices (external_user_id)
  WHERE deleted_at IS NULL;

CREATE INDEX devices_last_seen_idx
  ON devices (organization_id, last_seen_at DESC)
  WHERE deleted_at IS NULL;
```

---

## 9.3 `push_subscriptions`

Actual push destination.

For mobile, `endpoint` is null and `token_ciphertext` stores an encrypted FCM token.

For web, `endpoint`, `p256dh_key` and `auth_key` are used.

| Column               | Type                | Null | Notes                  |
| -------------------- | ------------------- | ---: | ---------------------- |
| id                   | uuid                |   No | PK                     |
| organization_id      | uuid                |   No |                        |
| device_id            | uuid                |   No |                        |
| provider_config_id   | uuid                |   No |                        |
| platform             | platform_type       |   No | Denormalized           |
| status               | subscription_status |   No |                        |
| token_fingerprint    | char(64)            |  Yes | SHA-256 lookup         |
| token_ciphertext     | bytea               |  Yes | Encrypted mobile token |
| endpoint             | text                |  Yes | Web Push URL           |
| endpoint_fingerprint | char(64)            |  Yes | SHA-256                |
| p256dh_key           | text                |  Yes | Web Push               |
| auth_key             | text                |  Yes | Web Push               |
| permission           | varchar(32)         |  Yes | granted/denied/default |
| subscribed_at        | timestamptz         |   No |                        |
| unsubscribed_at      | timestamptz         |  Yes |                        |
| last_validated_at    | timestamptz         |  Yes |                        |
| last_success_at      | timestamptz         |  Yes |                        |
| last_failure_at      | timestamptz         |  Yes |                        |
| failure_count        | integer             |   No | 0                      |
| invalid_reason       | varchar(255)        |  Yes |                        |
| expires_at           | timestamptz         |  Yes |                        |
| created_at           | timestamptz         |   No |                        |
| updated_at           | timestamptz         |   No |                        |
| deleted_at           | timestamptz         |  Yes |                        |

Validation constraints:

```sql
ALTER TABLE push_subscriptions
ADD CONSTRAINT push_subscriptions_payload_check CHECK (
  (
    platform IN ('android', 'ios')
    AND token_ciphertext IS NOT NULL
    AND token_fingerprint IS NOT NULL
    AND endpoint IS NULL
  )
  OR
  (
    platform = 'web'
    AND endpoint IS NOT NULL
    AND endpoint_fingerprint IS NOT NULL
    AND p256dh_key IS NOT NULL
    AND auth_key IS NOT NULL
  )
);
```

Indexes:

```sql
CREATE UNIQUE INDEX push_subscriptions_mobile_token_uq
  ON push_subscriptions (organization_id, provider_config_id, token_fingerprint)
  WHERE token_fingerprint IS NOT NULL
    AND deleted_at IS NULL;

CREATE UNIQUE INDEX push_subscriptions_web_endpoint_uq
  ON push_subscriptions (organization_id, provider_config_id, endpoint_fingerprint)
  WHERE endpoint_fingerprint IS NOT NULL
    AND deleted_at IS NULL;

CREATE INDEX push_subscriptions_active_platform_idx
  ON push_subscriptions (organization_id, platform, status)
  WHERE deleted_at IS NULL;

CREATE INDEX push_subscriptions_device_idx
  ON push_subscriptions (device_id)
  WHERE deleted_at IS NULL;

CREATE INDEX push_subscriptions_cleanup_idx
  ON push_subscriptions (status, last_failure_at)
  WHERE deleted_at IS NULL;
```

---

## 9.4 `topics`

Examples: politics, economy, sports, world, breaking-news.

| Column          | Type         | Null |
| --------------- | ------------ | ---: |
| id              | uuid         |   No |
| organization_id | uuid         |   No |
| name            | varchar(160) |   No |
| slug            | varchar(80)  |   No |
| description     | varchar(500) |  Yes |
| is_default      | boolean      |   No |
| is_public       | boolean      |   No |
| created_at      | timestamptz  |   No |
| updated_at      | timestamptz  |   No |
| deleted_at      | timestamptz  |  Yes |

```sql
CREATE UNIQUE INDEX topics_org_slug_uq
  ON topics (organization_id, lower(slug))
  WHERE deleted_at IS NULL;
```

---

## 9.5 `device_topics`

| Column          | Type        | Null |
| --------------- | ----------- | ---: |
| device_id       | uuid        |   No |
| topic_id        | uuid        |   No |
| subscribed_at   | timestamptz |   No |
| source          | varchar(32) |   No |
| unsubscribed_at | timestamptz |  Yes |

Primary key:

```sql
PRIMARY KEY (device_id, topic_id)
```

Active subscription filter:

```sql
CREATE INDEX device_topics_topic_active_idx
  ON device_topics (topic_id, device_id)
  WHERE unsubscribed_at IS NULL;
```

---

## 9.6 `segments`

Saved audience definitions.

| Column             | Type         | Null | Notes         |
| ------------------ | ------------ | ---: | ------------- |
| id                 | uuid         |   No |               |
| organization_id    | uuid         |   No |               |
| name               | varchar(160) |   No |               |
| slug               | varchar(80)  |   No |               |
| description        | varchar(500) |  Yes |               |
| rule_tree          | jsonb        |   No | Versioned DSL |
| estimated_count    | bigint       |  Yes | Cached        |
| estimated_at       | timestamptz  |  Yes |               |
| is_dynamic         | boolean      |   No |               |
| version            | integer      |   No |               |
| created_by_user_id | uuid         |   No |               |
| created_at         | timestamptz  |   No |               |
| updated_at         | timestamptz  |   No |               |
| deleted_at         | timestamptz  |  Yes |               |

```sql
CREATE UNIQUE INDEX segments_org_slug_uq
  ON segments (organization_id, lower(slug))
  WHERE deleted_at IS NULL;

CREATE INDEX segments_rule_tree_gin
  ON segments USING gin (rule_tree);
```

Example rule tree:

```json
{
  "version": 1,
  "operator": "and",
  "rules": [
    { "field": "platform", "operator": "in", "value": ["web", "android"] },
    { "field": "last_seen_at", "operator": "gte", "value": "P30D" },
    { "field": "topic", "operator": "contains", "value": "politics" }
  ]
}
```

Allowed fields and operators must be validated by the application.

---

## 9.7 `segment_snapshots`

Captures the exact recipient set for non-dynamic or approval-sensitive sends.

| Column          | Type          | Null |
| --------------- | ------------- | ---: |
| id              | uuid          |   No |
| segment_id      | uuid          |  Yes |
| notification_id | uuid          |  Yes |
| recipient_count | bigint        |   No |
| storage_uri     | varchar(2048) |  Yes |
| recipient_hash  | char(64)      |   No |
| created_at      | timestamptz   |   No |
| expires_at      | timestamptz   |  Yes |

For small snapshots, a join table may be used. For very large recipient sets, store compressed IDs in object storage and keep a hash in PostgreSQL.

---

# 10. Notification Authoring

## 10.1 `templates`

| Column               | Type            | Null |
| -------------------- | --------------- | ---: |
| id                   | uuid            |   No |
| organization_id      | uuid            |   No |
| name                 | varchar(160)    |   No |
| slug                 | varchar(80)     |   No |
| status               | template_status |   No |
| title_template       | varchar(160)    |   No |
| body_template        | varchar(500)    |   No |
| image_url_template   | varchar(2048)   |  Yes |
| click_url_template   | varchar(2048)   |  Yes |
| custom_data_template | jsonb           |   No |
| created_by_user_id   | uuid            |   No |
| created_at           | timestamptz     |   No |
| updated_at           | timestamptz     |   No |
| deleted_at           | timestamptz     |  Yes |

```sql
CREATE UNIQUE INDEX templates_org_slug_uq
  ON templates (organization_id, lower(slug))
  WHERE deleted_at IS NULL;
```

---

## 10.2 `notifications`

Primary notification entity.

| Column                   | Type                  | Null | Notes         |
| ------------------------ | --------------------- | ---: | ------------- |
| id                       | uuid                  |   No |               |
| organization_id          | uuid                  |   No |               |
| external_id              | varchar(190)          |  Yes | CMS reference |
| idempotency_key          | varchar(190)          |  Yes | Client key    |
| status                   | notification_status   |   No |               |
| priority                 | notification_priority |   No |               |
| title                    | varchar(160)          |   No |               |
| body                     | varchar(500)          |   No |               |
| image_url                | varchar(2048)         |  Yes |               |
| click_url                | varchar(2048)         |  Yes |               |
| icon_url                 | varchar(2048)         |  Yes | Web           |
| badge_url                | varchar(2048)         |  Yes | Web           |
| category                 | varchar(80)           |  Yes |               |
| locale                   | varchar(16)           |   No | tr-TR         |
| custom_data              | jsonb                 |   No |               |
| ttl_seconds              | integer               |   No |               |
| collapse_key             | varchar(128)          |  Yes |               |
| require_interaction      | boolean               |   No | Web           |
| silent                   | boolean               |   No |               |
| mutable_content          | boolean               |   No | iOS           |
| content_available        | boolean               |   No | iOS           |
| expected_recipient_count | bigint                |  Yes |               |
| final_recipient_count    | bigint                |  Yes |               |
| created_by_user_id       | uuid                  |   No |               |
| approved_by_user_id      | uuid                  |  Yes |               |
| approved_at              | timestamptz           |  Yes |               |
| scheduled_at             | timestamptz           |  Yes |               |
| queued_at                | timestamptz           |  Yes |               |
| send_started_at          | timestamptz           |  Yes |               |
| send_completed_at        | timestamptz           |  Yes |               |
| cancelled_at             | timestamptz           |  Yes |               |
| cancellation_reason      | varchar(500)          |  Yes |               |
| version                  | integer               |   No |               |
| created_at               | timestamptz           |   No |               |
| updated_at               | timestamptz           |   No |               |

Constraints:

```sql
ALTER TABLE notifications
ADD CONSTRAINT notifications_ttl_check
CHECK (ttl_seconds BETWEEN 0 AND 2419200);

ALTER TABLE notifications
ADD CONSTRAINT notifications_title_not_blank
CHECK (length(btrim(title)) > 0);

ALTER TABLE notifications
ADD CONSTRAINT notifications_body_not_blank
CHECK (length(btrim(body)) > 0);
```

Indexes:

```sql
CREATE UNIQUE INDEX notifications_org_external_uq
  ON notifications (organization_id, external_id)
  WHERE external_id IS NOT NULL;

CREATE UNIQUE INDEX notifications_org_idempotency_uq
  ON notifications (organization_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX notifications_org_status_created_idx
  ON notifications (organization_id, status, created_at DESC);

CREATE INDEX notifications_scheduled_idx
  ON notifications (scheduled_at)
  WHERE status = 'scheduled';

CREATE INDEX notifications_priority_created_idx
  ON notifications (priority, created_at DESC);
```

Default TTL recommendations:

- Breaking news: 1800 seconds
- Normal news: 21600 seconds
- Scheduled evergreen content: 86400 seconds

---

## 10.3 `notification_localizations`

Optional translated content.

| Column          | Type          | Null |
| --------------- | ------------- | ---: |
| id              | uuid          |   No |
| notification_id | uuid          |   No |
| locale          | varchar(16)   |   No |
| title           | varchar(160)  |   No |
| body            | varchar(500)  |   No |
| image_url       | varchar(2048) |  Yes |
| click_url       | varchar(2048) |  Yes |
| created_at      | timestamptz   |   No |
| updated_at      | timestamptz   |   No |

```sql
CREATE UNIQUE INDEX notification_localizations_uq
  ON notification_localizations (notification_id, locale);
```

---

## 10.4 `notification_targets`

A notification may have multiple target clauses.

| Column           | Type          | Null | Notes               |
| ---------------- | ------------- | ---: | ------------------- |
| id               | uuid          |   No |                     |
| notification_id  | uuid          |   No |                     |
| target_type      | target_type   |   No |                     |
| include          | boolean       |   No | Inclusion/exclusion |
| platform         | platform_type |  Yes |                     |
| topic_id         | uuid          |  Yes |                     |
| segment_id       | uuid          |  Yes |                     |
| device_id        | uuid          |  Yes |                     |
| external_user_id | uuid          |  Yes |                     |
| value            | jsonb         |  Yes | Future extension    |
| created_at       | timestamptz   |   No |                     |

Constraint:

```sql
ALTER TABLE notification_targets
ADD CONSTRAINT notification_targets_exactly_one_target CHECK (
  num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 1
  OR target_type = 'all'
);
```

Indexes:

```sql
CREATE INDEX notification_targets_notification_idx
  ON notification_targets (notification_id);

CREATE INDEX notification_targets_segment_idx
  ON notification_targets (segment_id)
  WHERE segment_id IS NOT NULL;
```

---

## 10.5 `notification_approvals`

| Column               | Type            | Null |
| -------------------- | --------------- | ---: |
| id                   | uuid            |   No |
| notification_id      | uuid            |   No |
| requested_by_user_id | uuid            |   No |
| reviewer_user_id     | uuid            |  Yes |
| status               | approval_status |   No |
| comment              | varchar(1000)   |  Yes |
| requested_at         | timestamptz     |   No |
| decided_at           | timestamptz     |  Yes |

```sql
CREATE INDEX notification_approvals_notification_idx
  ON notification_approvals (notification_id, requested_at DESC);

CREATE UNIQUE INDEX notification_approvals_pending_uq
  ON notification_approvals (notification_id)
  WHERE status = 'pending';
```

---

## 10.6 `notification_test_recipients`

Named internal test group.

| Column             | Type         | Null |
| ------------------ | ------------ | ---: |
| id                 | uuid         |   No |
| organization_id    | uuid         |   No |
| name               | varchar(160) |   No |
| device_id          | uuid         |   No |
| created_by_user_id | uuid         |   No |
| created_at         | timestamptz  |   No |

```sql
CREATE UNIQUE INDEX notification_test_recipients_uq
  ON notification_test_recipients (organization_id, name, device_id);
```

---

# 11. Scheduling and Queue State

## 11.1 `notification_jobs`

Durable representation of queue work.

| Column             | Type          | Null | Notes                 |
| ------------------ | ------------- | ---: | --------------------- |
| id                 | uuid          |   No |                       |
| notification_id    | uuid          |   No |                       |
| organization_id    | uuid          |   No |                       |
| job_type           | varchar(64)   |   No | resolve/send/finalize |
| status             | job_status    |   No |                       |
| priority           | smallint      |   No | 1-100                 |
| scheduled_for      | timestamptz   |   No |                       |
| attempts           | integer       |   No |                       |
| max_attempts       | integer       |   No |                       |
| locked_by          | varchar(190)  |  Yes | Worker ID             |
| locked_at          | timestamptz   |  Yes |                       |
| last_error_code    | varchar(120)  |  Yes |                       |
| last_error_message | varchar(2000) |  Yes |                       |
| completed_at       | timestamptz   |  Yes |                       |
| created_at         | timestamptz   |   No |                       |
| updated_at         | timestamptz   |   No |                       |

```sql
CREATE INDEX notification_jobs_pickup_idx
  ON notification_jobs (status, scheduled_for, priority DESC)
  WHERE status IN ('pending', 'queued');

CREATE INDEX notification_jobs_notification_idx
  ON notification_jobs (notification_id);

CREATE UNIQUE INDEX notification_jobs_unique_type_uq
  ON notification_jobs (notification_id, job_type)
  WHERE status NOT IN ('failed', 'cancelled');
```

---

## 11.2 `delivery_batches`

A resolved chunk of recipients.

| Column             | Type          | Null |
| ------------------ | ------------- | ---: |
| id                 | uuid          |   No |
| notification_id    | uuid          |   No |
| provider_config_id | uuid          |   No |
| platform           | platform_type |   No |
| batch_number       | integer       |   No |
| recipient_count    | integer       |   No |
| status             | job_status    |   No |
| queue_job_id       | varchar(190)  |  Yes |
| checksum           | char(64)      |   No |
| attempts           | integer       |   No |
| started_at         | timestamptz   |  Yes |
| completed_at       | timestamptz   |  Yes |
| created_at         | timestamptz   |   No |
| updated_at         | timestamptz   |   No |

```sql
CREATE UNIQUE INDEX delivery_batches_notification_number_uq
  ON delivery_batches (notification_id, platform, batch_number);

CREATE INDEX delivery_batches_status_idx
  ON delivery_batches (status, created_at);
```

Recommended batch sizes:

- FCM multicast: 500
- Web Push: 500 per queue job, 50–200 concurrent requests per worker depending on host limits

---

# 12. Delivery and Analytics

## 12.1 `delivery_attempts`

One row per subscription per provider attempt.

This is the largest table.

| Column                 | Type            | Null | Notes |
| ---------------------- | --------------- | ---: | ----- |
| id                     | uuid            |   No |       |
| organization_id        | uuid            |   No |       |
| notification_id        | uuid            |   No |       |
| delivery_batch_id      | uuid            |   No |       |
| push_subscription_id   | uuid            |   No |       |
| attempt_number         | smallint        |   No |       |
| provider               | provider_type   |   No |       |
| status                 | delivery_status |   No |       |
| provider_message_id    | varchar(255)    |  Yes |       |
| provider_error_code    | varchar(160)    |  Yes |       |
| provider_error_message | varchar(2000)   |  Yes |       |
| latency_ms             | integer         |  Yes |       |
| attempted_at           | timestamptz     |   No |       |
| accepted_at            | timestamptz     |  Yes |       |
| delivered_at           | timestamptz     |  Yes |       |
| created_at             | timestamptz     |   No |       |

Constraints:

```sql
ALTER TABLE delivery_attempts
ADD CONSTRAINT delivery_attempts_attempt_check
CHECK (attempt_number BETWEEN 1 AND 10);
```

Indexes:

```sql
CREATE INDEX delivery_attempts_notification_status_idx
  ON delivery_attempts (notification_id, status);

CREATE INDEX delivery_attempts_subscription_idx
  ON delivery_attempts (push_subscription_id, attempted_at DESC);

CREATE INDEX delivery_attempts_provider_error_idx
  ON delivery_attempts (provider, provider_error_code, attempted_at DESC)
  WHERE status IN ('failed', 'invalid_token', 'throttled');

CREATE UNIQUE INDEX delivery_attempts_unique_attempt_uq
  ON delivery_attempts (
    notification_id,
    push_subscription_id,
    attempt_number
  );
```

Retention:

- Raw attempts: 90 days by default
- Aggregated metrics: retained indefinitely
- Invalid token results: kept at least 180 days in audit summary

---

## 12.2 `notification_events`

Client and provider event stream.

| Column               | Type          | Null |
| -------------------- | ------------- | ---: |
| id                   | uuid          |   No |
| organization_id      | uuid          |   No |
| notification_id      | uuid          |   No |
| push_subscription_id | uuid          |  Yes |
| device_id            | uuid          |  Yes |
| external_user_id     | uuid          |  Yes |
| event_type           | event_type    |   No |
| event_id             | varchar(190)  |  Yes |
| occurred_at          | timestamptz   |   No |
| received_at          | timestamptz   |   No |
| ip_address           | inet          |  Yes |
| user_agent           | varchar(1024) |  Yes |
| metadata             | jsonb         |   No |

```sql
CREATE UNIQUE INDEX notification_events_event_id_uq
  ON notification_events (organization_id, event_id)
  WHERE event_id IS NOT NULL;

CREATE INDEX notification_events_notification_type_idx
  ON notification_events (notification_id, event_type, occurred_at);

CREATE INDEX notification_events_device_idx
  ON notification_events (device_id, occurred_at DESC)
  WHERE device_id IS NOT NULL;

CREATE INDEX notification_events_metadata_gin
  ON notification_events USING gin (metadata);
```

Event ingestion must be idempotent.

---

## 12.3 `notification_metrics_daily`

Pre-aggregated daily analytics.

| Column               | Type          | Null |
| -------------------- | ------------- | ---: |
| organization_id      | uuid          |   No |
| notification_id      | uuid          |   No |
| metric_date          | date          |   No |
| platform             | platform_type |   No |
| targeted_count       | bigint        |   No |
| attempted_count      | bigint        |   No |
| accepted_count       | bigint        |   No |
| delivered_count      | bigint        |   No |
| failed_count         | bigint        |   No |
| invalid_count        | bigint        |   No |
| opened_count         | bigint        |   No |
| clicked_count        | bigint        |   No |
| unique_opened_count  | bigint        |   No |
| unique_clicked_count | bigint        |   No |
| updated_at           | timestamptz   |   No |

Primary key:

```sql
PRIMARY KEY (
  organization_id,
  notification_id,
  metric_date,
  platform
)
```

This table may be rebuilt from raw events.

---

## 12.4 `audience_metrics_daily`

Daily subscriber counts.

| Column               | Type          | Null |
| -------------------- | ------------- | ---: |
| organization_id      | uuid          |   No |
| metric_date          | date          |   No |
| platform             | platform_type |   No |
| active_subscriptions | bigint        |   No |
| new_subscriptions    | bigint        |   No |
| unsubscribed         | bigint        |   No |
| invalidated          | bigint        |   No |
| active_devices_30d   | bigint        |   No |
| created_at           | timestamptz   |   No |

Primary key:

```sql
PRIMARY KEY (organization_id, metric_date, platform)
```

---

# 13. Webhooks and Integration Events

## 13.1 `webhook_endpoints`

| Column                    | Type          | Null |
| ------------------------- | ------------- | ---: |
| id                        | uuid          |   No |
| organization_id           | uuid          |   No |
| name                      | varchar(160)  |   No |
| url                       | varchar(2048) |   No |
| event_types               | text[]        |   No |
| signing_secret_ciphertext | bytea         |   No |
| enabled                   | boolean       |   No |
| timeout_ms                | integer       |   No |
| max_attempts              | integer       |   No |
| created_by_user_id        | uuid          |   No |
| created_at                | timestamptz   |   No |
| updated_at                | timestamptz   |   No |
| deleted_at                | timestamptz   |  Yes |

```sql
CREATE INDEX webhook_endpoints_enabled_idx
  ON webhook_endpoints (organization_id, enabled)
  WHERE deleted_at IS NULL;
```

---

## 13.2 `webhook_deliveries`

| Column                | Type                    | Null |
| --------------------- | ----------------------- | ---: |
| id                    | uuid                    |   No |
| webhook_endpoint_id   | uuid                    |   No |
| event_type            | varchar(120)            |   No |
| event_id              | uuid                    |   No |
| status                | webhook_delivery_status |   No |
| attempt_number        | integer                 |   No |
| request_body          | jsonb                   |   No |
| response_status       | integer                 |  Yes |
| response_body_excerpt | varchar(2000)           |  Yes |
| error_message         | varchar(2000)           |  Yes |
| next_attempt_at       | timestamptz             |  Yes |
| attempted_at          | timestamptz             |  Yes |
| completed_at          | timestamptz             |  Yes |
| created_at            | timestamptz             |   No |

```sql
CREATE INDEX webhook_deliveries_retry_idx
  ON webhook_deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'failed');

CREATE INDEX webhook_deliveries_endpoint_idx
  ON webhook_deliveries (webhook_endpoint_id, created_at DESC);
```

---

## 13.3 `outbox_events`

Transactional outbox for reliable event publication.

| Column          | Type          | Null |
| --------------- | ------------- | ---: |
| id              | uuid          |   No |
| organization_id | uuid          |   No |
| aggregate_type  | varchar(120)  |   No |
| aggregate_id    | uuid          |   No |
| event_type      | varchar(120)  |   No |
| payload         | jsonb         |   No |
| occurred_at     | timestamptz   |   No |
| published_at    | timestamptz   |  Yes |
| attempts        | integer       |   No |
| last_error      | varchar(2000) |  Yes |
| created_at      | timestamptz   |   No |

```sql
CREATE INDEX outbox_events_unpublished_idx
  ON outbox_events (created_at)
  WHERE published_at IS NULL;

CREATE INDEX outbox_events_aggregate_idx
  ON outbox_events (aggregate_type, aggregate_id, occurred_at);
```

Business mutations and their outbox events must be committed in the same transaction.

---

# 14. Reliability and Recovery

## 14.1 `dead_letter_items`

| Column              | Type          | Null |
| ------------------- | ------------- | ---: |
| id                  | uuid          |   No |
| organization_id     | uuid          |   No |
| source_queue        | varchar(160)  |   No |
| job_name            | varchar(160)  |   No |
| job_key             | varchar(190)  |  Yes |
| payload             | jsonb         |   No |
| error_code          | varchar(160)  |  Yes |
| error_message       | varchar(4000) |   No |
| stack_trace         | text          |  Yes |
| attempts            | integer       |   No |
| failed_at           | timestamptz   |   No |
| resolved_at         | timestamptz   |  Yes |
| resolved_by_user_id | uuid          |  Yes |
| resolution_note     | varchar(1000) |  Yes |
| created_at          | timestamptz   |   No |

```sql
CREATE INDEX dead_letter_items_open_idx
  ON dead_letter_items (organization_id, failed_at DESC)
  WHERE resolved_at IS NULL;
```

---

## 14.2 `idempotency_records`

Generic API idempotency storage.

| Column          | Type         | Null |
| --------------- | ------------ | ---: |
| id              | uuid         |   No |
| organization_id | uuid         |   No |
| idempotency_key | varchar(190) |   No |
| request_method  | varchar(16)  |   No |
| request_path    | varchar(500) |   No |
| request_hash    | char(64)     |   No |
| response_status | integer      |  Yes |
| response_body   | jsonb        |  Yes |
| resource_type   | varchar(120) |  Yes |
| resource_id     | uuid         |  Yes |
| locked_until    | timestamptz  |  Yes |
| expires_at      | timestamptz  |   No |
| created_at      | timestamptz  |   No |
| updated_at      | timestamptz  |   No |

```sql
CREATE UNIQUE INDEX idempotency_records_key_uq
  ON idempotency_records (
    organization_id,
    idempotency_key,
    request_method,
    request_path
  );

CREATE INDEX idempotency_records_expiry_idx
  ON idempotency_records (expires_at);
```

Default retention: 24 hours. Notification creation keys may be retained for 7 days.

---

# 15. Audit and Security

## 15.1 `audit_logs`

Immutable record of security and business actions.

| Column           | Type          | Null |
| ---------------- | ------------- | ---: |
| id               | uuid          |   No |
| organization_id  | uuid          |   No |
| actor_user_id    | uuid          |  Yes |
| actor_api_key_id | uuid          |  Yes |
| actor_type       | varchar(32)   |   No |
| action           | varchar(160)  |   No |
| resource_type    | varchar(120)  |   No |
| resource_id      | uuid          |  Yes |
| request_id       | uuid          |  Yes |
| ip_address       | inet          |  Yes |
| user_agent       | varchar(1024) |  Yes |
| before_state     | jsonb         |  Yes |
| after_state      | jsonb         |  Yes |
| metadata         | jsonb         |   No |
| created_at       | timestamptz   |   No |

Constraint:

```sql
ALTER TABLE audit_logs
ADD CONSTRAINT audit_logs_single_actor_check CHECK (
  num_nonnulls(actor_user_id, actor_api_key_id) <= 1
);
```

Indexes:

```sql
CREATE INDEX audit_logs_org_created_idx
  ON audit_logs (organization_id, created_at DESC);

CREATE INDEX audit_logs_actor_user_idx
  ON audit_logs (actor_user_id, created_at DESC)
  WHERE actor_user_id IS NOT NULL;

CREATE INDEX audit_logs_resource_idx
  ON audit_logs (resource_type, resource_id, created_at DESC);

CREATE INDEX audit_logs_action_idx
  ON audit_logs (organization_id, action, created_at DESC);
```

Application roles must never have `UPDATE` or `DELETE` permission on this table.

---

## 15.2 `security_events`

Authentication and anomaly events.

| Column                  | Type          | Null |
| ----------------------- | ------------- | ---: |
| id                      | uuid          |   No |
| organization_id         | uuid          |  Yes |
| user_id                 | uuid          |  Yes |
| event_type              | varchar(160)  |   No |
| severity                | varchar(16)   |   No |
| ip_address              | inet          |  Yes |
| user_agent              | varchar(1024) |  Yes |
| details                 | jsonb         |   No |
| occurred_at             | timestamptz   |   No |
| acknowledged_at         | timestamptz   |  Yes |
| acknowledged_by_user_id | uuid          |  Yes |

```sql
CREATE INDEX security_events_unacknowledged_idx
  ON security_events (severity, occurred_at DESC)
  WHERE acknowledged_at IS NULL;
```

Examples:

- login_failed
- account_locked
- refresh_token_reuse
- api_key_rejected
- ip_allowlist_rejected
- suspicious_bulk_send
- provider_secret_missing

---

# 16. Foreign Key Strategy

Recommended delete behavior:

| Parent            | Child                       | Behavior                               |
| ----------------- | --------------------------- | -------------------------------------- |
| organizations     | all organization-owned rows | RESTRICT in production                 |
| users             | audit_logs                  | SET NULL                               |
| users             | notifications.created_by    | RESTRICT                               |
| devices           | push_subscriptions          | CASCADE only for explicit GDPR purge   |
| notifications     | delivery_batches            | CASCADE                                |
| notifications     | delivery_attempts           | CASCADE only through retention tooling |
| provider_configs  | push_subscriptions          | RESTRICT                               |
| segments          | notification_targets        | RESTRICT                               |
| topics            | device_topics               | CASCADE                                |
| webhook_endpoints | webhook_deliveries          | RESTRICT                               |

Do not rely on automatic cascade deletion for operational history.

---

# 17. Row-Level Security

Initial single-organization deployment may enforce tenant isolation in the application layer.

Before enabling multi-tenant SaaS mode, PostgreSQL Row-Level Security must be added.

Example:

```sql
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY notifications_tenant_policy
ON notifications
USING (
  organization_id = current_setting('app.organization_id')::uuid
);
```

The API must set the organization context per transaction:

```sql
SET LOCAL app.organization_id = '...';
```

RLS is recommended before onboarding any second organization.

---

# 18. Partitioning Strategy

## 18.1 Candidate tables

- delivery_attempts by `attempted_at`
- notification_events by `occurred_at`
- audit_logs by `created_at`
- webhook_deliveries by `created_at`
- outbox_events by `created_at`

Example:

```sql
CREATE TABLE delivery_attempts (
  ...
) PARTITION BY RANGE (attempted_at);

CREATE TABLE delivery_attempts_2026_07
PARTITION OF delivery_attempts
FOR VALUES FROM ('2026-07-01') TO ('2026-08-01');
```

Create the next three monthly partitions in advance.

Retention jobs should drop complete old partitions instead of deleting rows individually.

---

# 19. Data Retention

| Data                      |          Default retention |
| ------------------------- | -------------------------: |
| Active subscriptions      | Until unsubscribe or purge |
| Invalid subscriptions     |                   180 days |
| Delivery attempts         |                    90 days |
| Notification events       |                   365 days |
| Daily metrics             |                 Indefinite |
| Audit logs                |                   730 days |
| Security events           |                   730 days |
| Sessions                  |       30 days after expiry |
| Idempotency records       |                   1–7 days |
| Dead letters              |  180 days after resolution |
| Webhook delivery payloads |                    90 days |

Retention must be configurable per organization but cannot be shorter than legal/security minimums defined by the operator.

---

# 20. Encryption

## 20.1 Application-level encryption

Encrypt these fields before database insertion:

- push_subscriptions.token_ciphertext
- provider_configs secret material if external secrets are unavailable
- user_mfa_methods.secret_ciphertext
- webhook_endpoints.signing_secret_ciphertext

Use envelope encryption:

1. Generate a data encryption key.
2. Encrypt data using AES-256-GCM.
3. Encrypt the data key with KMS or Vault.
4. Store ciphertext, nonce, authentication tag and key version.

## 20.2 Searchable fingerprints

Use SHA-256 fingerprints for exact deduplication of:

- FCM token
- Web Push endpoint

Never use the raw secret as an index key.

---

# 21. Data Integrity Rules

The application and database must enforce:

1. A completed notification cannot return to draft.
2. A cancelled notification cannot be queued.
3. A notification cannot be sent without at least one target.
4. A breaking notification requiring approval cannot be queued without approval.
5. An inactive subscription cannot receive a new delivery attempt.
6. Invalid provider tokens automatically mark the subscription `invalid`.
7. Duplicate idempotency keys return the original resource.
8. Delivery attempt number is monotonic per notification/subscription pair.
9. Audit rows are immutable.
10. Notification title and body are stored as final rendered values before queueing.

Complex workflow rules should be enforced by the service layer inside transactions.

---

# 22. Transaction Boundaries

## 22.1 Create notification

Single transaction:

1. Insert `notifications`
2. Insert `notification_targets`
3. Insert `audit_logs`
4. Insert `outbox_events`
5. Commit

## 22.2 Approve notification

Single transaction:

1. Lock notification row
2. Validate version and state
3. Update approval row
4. Update notification status
5. Insert audit log
6. Insert outbox event
7. Commit

## 22.3 Queue notification

Single transaction:

1. Lock notification row
2. Validate approved/scheduled state
3. Update status to queued
4. Insert durable notification job
5. Insert audit log
6. Insert outbox event
7. Commit

BullMQ publication happens from the outbox processor after commit.

---

# 23. Prisma Mapping Guidance

Recommended Prisma conventions:

```prisma
model Notification {
  id                     String   @id @default(uuid()) @db.Uuid
  organizationId         String   @map("organization_id") @db.Uuid
  title                  String   @db.VarChar(160)
  body                   String   @db.VarChar(500)
  expectedRecipientCount BigInt?  @map("expected_recipient_count")
  createdAt              DateTime @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt              DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)

  organization Organization @relation(fields: [organizationId], references: [id])

  @@map("notifications")
  @@index([organizationId, createdAt])
}
```

Important:

- Map all database names explicitly.
- Use `BigInt` for counters.
- Use `Decimal` only where financial precision is needed.
- Use raw migrations for partial indexes, `citext`, partitioning and RLS.
- Do not use Prisma `Json` for fields that require indexed relational queries.
- Do not use `onDelete: Cascade` without matching this document.

---

# 24. Migration Order

Recommended initial migration sequence:

1. Extensions
2. Enums
3. Organizations and settings
4. Users, roles, permissions
5. MFA, sessions, API keys, IP allowlist
6. Provider configurations
7. External users, devices, subscriptions
8. Topics and segments
9. Templates and notifications
10. Targets, approvals and test recipients
11. Durable jobs and delivery batches
12. Delivery attempts and events
13. Aggregate metrics
14. Webhooks and outbox
15. Dead letters and idempotency
16. Audit and security events
17. Indexes
18. Seed data

Each migration must be reversible unless it deletes or transforms historical data. Irreversible migrations require a backup and documented rollback procedure.

---

# 25. Seed Data

Seed:

- One organization
- Organization settings
- Default permissions
- Default roles
- Role-permission mappings
- Optional first owner user
- Default topics:
  - breaking-news
  - politics
  - economy
  - world
  - sports
  - culture
  - technology

Never seed real credentials.

---

# 26. Backup and Restore

Minimum production policy:

- Daily full PostgreSQL backup
- Continuous WAL archiving where available
- Backup encryption
- Backup stored outside the primary server
- 30 daily restore points
- Monthly restore test
- Documented RPO: 15 minutes
- Documented RTO: 2 hours

A backup is not considered valid until restored successfully in an isolated environment.

---

# 27. Performance Baselines

Initial capacity target:

- 300,000 subscriptions
- 250,000 recipients per breaking-news notification
- 20 notifications per hour at peak
- 5 million delivery attempts per day
- 50 million event rows before mandatory partitioning

Expected indexes must support:

- active subscriptions by platform
- subscriptions by topic
- notifications by status and time
- due scheduled notifications
- delivery status by notification
- click/open analytics by notification
- audit history by actor/resource

Run `EXPLAIN (ANALYZE, BUFFERS)` on all high-volume queries before production rollout.

---

# 28. Prohibited Patterns

Do not:

- Store Firebase service-account JSON in PostgreSQL
- Store plaintext FCM tokens
- Store plaintext refresh tokens or API keys
- Use one giant JSON column for devices or notifications
- Query all subscriptions into API memory
- Delete invalid tokens without audit
- Update audit logs
- Treat Redis as durable storage
- Generate recipient lists synchronously inside HTTP request handlers
- Use offset pagination on high-volume operational tables
- Add unbounded text fields to high-volume tables

Use cursor pagination for:

- devices
- subscriptions
- notifications
- delivery attempts
- audit logs
- events

---

# 29. ER Diagram

```mermaid
erDiagram
  ORGANIZATIONS ||--|| ORGANIZATION_SETTINGS : has
  ORGANIZATIONS ||--o{ USERS : contains
  ORGANIZATIONS ||--o{ PROVIDER_CONFIGS : configures
  ORGANIZATIONS ||--o{ DEVICES : owns
  ORGANIZATIONS ||--o{ NOTIFICATIONS : creates

  USERS ||--o{ USER_ROLES : assigned
  ROLES ||--o{ USER_ROLES : includes
  ROLES ||--o{ ROLE_PERMISSIONS : has
  PERMISSIONS ||--o{ ROLE_PERMISSIONS : grants
  USERS ||--o{ SESSIONS : opens
  USERS ||--o{ USER_MFA_METHODS : secures
  USERS ||--o{ API_KEYS : creates

  EXTERNAL_USERS ||--o{ DEVICES : owns
  DEVICES ||--o{ PUSH_SUBSCRIPTIONS : has
  PROVIDER_CONFIGS ||--o{ PUSH_SUBSCRIPTIONS : serves
  DEVICES ||--o{ DEVICE_TOPICS : subscribes
  TOPICS ||--o{ DEVICE_TOPICS : includes

  SEGMENTS ||--o{ SEGMENT_SNAPSHOTS : snapshots
  NOTIFICATIONS ||--o{ NOTIFICATION_TARGETS : targets
  NOTIFICATIONS ||--o{ NOTIFICATION_APPROVALS : requires
  NOTIFICATIONS ||--o{ NOTIFICATION_JOBS : schedules
  NOTIFICATIONS ||--o{ DELIVERY_BATCHES : splits
  DELIVERY_BATCHES ||--o{ DELIVERY_ATTEMPTS : contains
  PUSH_SUBSCRIPTIONS ||--o{ DELIVERY_ATTEMPTS : receives
  NOTIFICATIONS ||--o{ NOTIFICATION_EVENTS : emits

  WEBHOOK_ENDPOINTS ||--o{ WEBHOOK_DELIVERIES : receives
```

---

# 30. Final Implementation Checklist

Before marking the database layer complete:

- [ ] All enums exist
- [ ] All foreign keys match the documented delete behavior
- [ ] Partial unique indexes are created with raw SQL migrations
- [ ] Password, token and API key fields are never plaintext
- [ ] Seed roles and permissions are installed
- [ ] Notification state transitions are transaction-safe
- [ ] Outbox pattern is implemented
- [ ] Idempotency is implemented for create/send endpoints
- [ ] Audit tables are append-only
- [ ] High-volume queries have indexes
- [ ] Retention jobs are documented
- [ ] Backup and restore are tested
- [ ] Prisma schema matches database names and types
- [ ] Integration tests verify duplicate prevention
- [ ] Integration tests verify invalid-token cleanup
- [ ] Integration tests verify tenant isolation
- [ ] No production secret appears in migrations or seed files

---

# 31. Codex Implementation Prompt

Use this prompt after committing this file:

```text
Read AGENTS.md, docs/SYSTEM_ARCHITECTURE.md and docs/DATABASE.md completely.

Implement only the PostgreSQL and Prisma database layer described in DATABASE.md.

Requirements:
- Use PostgreSQL 16 and Prisma.
- Create schema.prisma.
- Create SQL migrations for extensions, citext, partial indexes and constraints.
- Create seed scripts for permissions, default roles and topics.
- Do not implement API controllers, Firebase, Web Push or UI.
- Never add real secrets.
- Add integration tests for uniqueness, foreign keys, idempotency and notification state constraints.
- Add a README section with migration, seed, reset and test commands.
- Run formatting, Prisma validation and database tests.
- Report exact commands executed and their results.
- Do not claim success for commands that were not executed.
```

---

**End of document**

## OneSignal migration and cutover records

The forward-only `onesignal_migration_cutover` migration adds sanitized import
state, quarantined row diagnostics, deterministic cohort assignments, routing
configuration, a logical-notification send ledger, acceptance evidence, and
append-only cutover events. Raw tokens, browser endpoints, p256dh/auth keys,
OneSignal REST keys, and provider credentials are not stored in migration
tables. SHA-256 constraints protect checksums, identity fingerprints,
deduplication keys, and step-up evidence hashes.

Tenant/environment consistency is enforced in PostgreSQL for imported records,
cohort targets, notification/provider assignments, and subscriptions.
Historical records use restrictive foreign keys. Cutover events are immutable
through a trigger. Routing rollback changes only forward state and pending
assignments; it never reverses a schema migration or deletes history.
