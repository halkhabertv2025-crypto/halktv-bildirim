CREATE TYPE platform_type AS ENUM ('web', 'android', 'ios');
CREATE TYPE subscription_status AS ENUM (
  'active',
  'unsubscribed',
  'invalid',
  'expired',
  'blocked'
);
CREATE TYPE provider_type AS ENUM ('fcm', 'web_push');
CREATE TYPE device_environment AS ENUM ('production', 'staging', 'development');

CREATE TABLE provider_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  provider provider_type NOT NULL,
  name varchar(160) NOT NULL,
  environment device_environment NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  project_identifier varchar(255),
  public_key text,
  secret_reference varchar(500),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT provider_configs_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT provider_configs_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT provider_configs_project_identifier_not_blank CHECK (
    project_identifier IS NULL OR length(btrim(project_identifier)) > 0
  ),
  CONSTRAINT provider_configs_public_key_not_blank CHECK (
    public_key IS NULL OR length(btrim(public_key)) > 0
  ),
  CONSTRAINT provider_configs_secret_reference_not_blank CHECK (
    secret_reference IS NULL OR length(btrim(secret_reference)) > 0
  ),
  CONSTRAINT provider_configs_config_object_check CHECK (jsonb_typeof(config) = 'object'),
  CONSTRAINT provider_configs_version_check CHECK (version > 0)
);

CREATE UNIQUE INDEX provider_configs_org_provider_env_uq
  ON provider_configs (organization_id, provider, environment)
  WHERE deleted_at IS NULL;
CREATE INDEX provider_configs_enabled_idx
  ON provider_configs (organization_id, enabled)
  WHERE deleted_at IS NULL;

CREATE TABLE external_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  external_id varchar(190) NOT NULL,
  locale varchar(16),
  country_code char(2),
  city varchar(120),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT external_users_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT external_users_external_id_not_blank CHECK (length(btrim(external_id)) > 0),
  CONSTRAINT external_users_attributes_object_check CHECK (jsonb_typeof(attributes) = 'object')
);

CREATE UNIQUE INDEX external_users_org_external_uq
  ON external_users (organization_id, external_id)
  WHERE deleted_at IS NULL;
CREATE INDEX external_users_attributes_gin ON external_users USING gin (attributes);

CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  external_user_id uuid,
  platform platform_type NOT NULL,
  environment device_environment NOT NULL,
  installation_id varchar(190) NOT NULL,
  app_version varchar(64),
  sdk_version varchar(64),
  os_name varchar(64),
  os_version varchar(64),
  browser_name varchar(64),
  browser_version varchar(64),
  device_model varchar(160),
  locale varchar(16),
  timezone varchar(64),
  country_code char(2),
  ip_address inet,
  user_agent varchar(1024),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT devices_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT devices_external_user_fk
    FOREIGN KEY (external_user_id) REFERENCES external_users(id) ON DELETE SET NULL,
  CONSTRAINT devices_installation_id_not_blank CHECK (length(btrim(installation_id)) > 0)
);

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

CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  device_id uuid NOT NULL,
  provider_config_id uuid NOT NULL,
  platform platform_type NOT NULL,
  status subscription_status NOT NULL DEFAULT 'active',
  token_fingerprint char(64),
  token_ciphertext bytea,
  endpoint text,
  endpoint_fingerprint char(64),
  p256dh_key text,
  auth_key text,
  permission varchar(32),
  subscribed_at timestamptz NOT NULL DEFAULT now(),
  unsubscribed_at timestamptz,
  last_validated_at timestamptz,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0,
  invalid_reason varchar(255),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT push_subscriptions_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT push_subscriptions_device_fk
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
  CONSTRAINT push_subscriptions_provider_config_fk
    FOREIGN KEY (provider_config_id) REFERENCES provider_configs(id) ON DELETE RESTRICT,
  CONSTRAINT push_subscriptions_failure_count_check CHECK (failure_count >= 0),
  CONSTRAINT push_subscriptions_permission_check CHECK (
    permission IS NULL OR permission IN ('granted', 'denied', 'default')
  ),
  CONSTRAINT push_subscriptions_unsubscribed_at_check CHECK (
    (status = 'unsubscribed' AND unsubscribed_at IS NOT NULL)
    OR (status <> 'unsubscribed' AND unsubscribed_at IS NULL)
  ),
  CONSTRAINT push_subscriptions_payload_check CHECK (
    (
      platform IN ('android', 'ios')
      AND token_ciphertext IS NOT NULL
      AND token_fingerprint IS NOT NULL
      AND endpoint IS NULL
      AND endpoint_fingerprint IS NULL
      AND p256dh_key IS NULL
      AND auth_key IS NULL
    )
    OR
    (
      platform = 'web'
      AND token_ciphertext IS NULL
      AND token_fingerprint IS NULL
      AND endpoint IS NOT NULL
      AND endpoint_fingerprint IS NOT NULL
      AND p256dh_key IS NOT NULL
      AND auth_key IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX push_subscriptions_mobile_token_uq
  ON push_subscriptions (organization_id, provider_config_id, token_fingerprint)
  WHERE token_fingerprint IS NOT NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX push_subscriptions_web_endpoint_uq
  ON push_subscriptions (organization_id, provider_config_id, endpoint_fingerprint)
  WHERE endpoint_fingerprint IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX push_subscriptions_active_platform_idx
  ON push_subscriptions (organization_id, platform, status)
  WHERE deleted_at IS NULL;
CREATE INDEX push_subscriptions_device_idx
  ON push_subscriptions (device_id)
  WHERE deleted_at IS NULL;
CREATE INDEX push_subscriptions_cleanup_idx
  ON push_subscriptions (status, last_failure_at)
  WHERE deleted_at IS NULL;

CREATE TABLE topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name varchar(160) NOT NULL,
  slug varchar(80) NOT NULL,
  description varchar(500),
  is_default boolean NOT NULL DEFAULT false,
  is_public boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT topics_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT topics_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT topics_slug_not_blank CHECK (length(btrim(slug)) > 0)
);

CREATE UNIQUE INDEX topics_org_slug_uq
  ON topics (organization_id, lower(slug))
  WHERE deleted_at IS NULL;

CREATE TABLE device_topics (
  device_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  subscribed_at timestamptz NOT NULL DEFAULT now(),
  source varchar(32) NOT NULL,
  unsubscribed_at timestamptz,
  CONSTRAINT device_topics_pkey PRIMARY KEY (device_id, topic_id),
  CONSTRAINT device_topics_device_fk
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
  CONSTRAINT device_topics_topic_fk
    FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE CASCADE,
  CONSTRAINT device_topics_source_not_blank CHECK (length(btrim(source)) > 0),
  CONSTRAINT device_topics_unsubscribed_at_check CHECK (
    unsubscribed_at IS NULL OR unsubscribed_at >= subscribed_at
  )
);

CREATE INDEX device_topics_topic_active_idx
  ON device_topics (topic_id, device_id)
  WHERE unsubscribed_at IS NULL;

CREATE TABLE segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name varchar(160) NOT NULL,
  slug varchar(80) NOT NULL,
  description varchar(500),
  rule_tree jsonb NOT NULL,
  estimated_count bigint,
  estimated_at timestamptz,
  is_dynamic boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT segments_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT segments_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT segments_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT segments_slug_not_blank CHECK (length(btrim(slug)) > 0),
  CONSTRAINT segments_rule_tree_object_check CHECK (jsonb_typeof(rule_tree) = 'object'),
  CONSTRAINT segments_estimated_count_check CHECK (
    estimated_count IS NULL OR estimated_count >= 0
  ),
  CONSTRAINT segments_version_check CHECK (version > 0)
);

CREATE UNIQUE INDEX segments_org_slug_uq
  ON segments (organization_id, lower(slug))
  WHERE deleted_at IS NULL;
CREATE INDEX segments_rule_tree_gin ON segments USING gin (rule_tree);

CREATE TABLE segment_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  segment_id uuid,
  notification_id uuid,
  recipient_count bigint NOT NULL,
  storage_uri varchar(2048),
  recipient_hash char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  CONSTRAINT segment_snapshots_segment_fk
    FOREIGN KEY (segment_id) REFERENCES segments(id) ON DELETE SET NULL,
  CONSTRAINT segment_snapshots_recipient_count_check CHECK (recipient_count >= 0),
  CONSTRAINT segment_snapshots_recipient_hash_not_blank CHECK (
    length(btrim(recipient_hash)) > 0
  )
);
