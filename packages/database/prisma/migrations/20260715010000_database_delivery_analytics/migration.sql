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

CREATE TABLE delivery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  delivery_batch_id uuid NOT NULL,
  push_subscription_id uuid NOT NULL,
  attempt_number smallint NOT NULL,
  provider provider_type NOT NULL,
  status delivery_status NOT NULL,
  provider_message_id varchar(255),
  provider_error_code varchar(160),
  provider_error_message varchar(2000),
  latency_ms integer,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delivery_attempts_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT delivery_attempts_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE RESTRICT,
  CONSTRAINT delivery_attempts_delivery_batch_fk
    FOREIGN KEY (delivery_batch_id) REFERENCES delivery_batches(id) ON DELETE RESTRICT,
  CONSTRAINT delivery_attempts_push_subscription_fk
    FOREIGN KEY (push_subscription_id) REFERENCES push_subscriptions(id) ON DELETE RESTRICT,
  CONSTRAINT delivery_attempts_attempt_check CHECK (attempt_number BETWEEN 1 AND 10),
  CONSTRAINT delivery_attempts_latency_check CHECK (latency_ms IS NULL OR latency_ms >= 0),
  CONSTRAINT delivery_attempts_provider_message_id_not_blank CHECK (
    provider_message_id IS NULL OR length(btrim(provider_message_id)) > 0
  ),
  CONSTRAINT delivery_attempts_provider_error_code_not_blank CHECK (
    provider_error_code IS NULL OR length(btrim(provider_error_code)) > 0
  ),
  CONSTRAINT delivery_attempts_provider_error_message_not_blank CHECK (
    provider_error_message IS NULL OR length(btrim(provider_error_message)) > 0
  ),
  CONSTRAINT delivery_attempts_accepted_after_attempt_check CHECK (
    accepted_at IS NULL OR accepted_at >= attempted_at
  ),
  CONSTRAINT delivery_attempts_delivered_after_acceptance_check CHECK (
    delivered_at IS NULL OR (accepted_at IS NOT NULL AND delivered_at >= accepted_at)
  ),
  CONSTRAINT delivery_attempts_status_timestamp_check CHECK (
    (status <> 'accepted' OR accepted_at IS NOT NULL)
    AND (status <> 'delivered' OR delivered_at IS NOT NULL)
  ),
  CONSTRAINT delivery_attempts_unique_attempt_uq
    UNIQUE (notification_id, push_subscription_id, attempt_number)
);

CREATE INDEX delivery_attempts_notification_status_idx
  ON delivery_attempts (notification_id, status);
CREATE INDEX delivery_attempts_subscription_idx
  ON delivery_attempts (push_subscription_id, attempted_at DESC);
CREATE INDEX delivery_attempts_batch_idx ON delivery_attempts (delivery_batch_id);
CREATE INDEX delivery_attempts_organization_attempted_idx
  ON delivery_attempts (organization_id, attempted_at DESC);
CREATE INDEX delivery_attempts_provider_error_idx
  ON delivery_attempts (provider, provider_error_code, attempted_at DESC)
  WHERE status IN ('failed', 'invalid_token', 'throttled');

CREATE TABLE notification_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  push_subscription_id uuid,
  device_id uuid,
  external_user_id uuid,
  event_type event_type NOT NULL,
  event_id varchar(190),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  ip_address inet,
  user_agent varchar(1024),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT notification_events_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT notification_events_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE RESTRICT,
  CONSTRAINT notification_events_push_subscription_fk
    FOREIGN KEY (push_subscription_id) REFERENCES push_subscriptions(id) ON DELETE RESTRICT,
  CONSTRAINT notification_events_device_fk
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE RESTRICT,
  CONSTRAINT notification_events_external_user_fk
    FOREIGN KEY (external_user_id) REFERENCES external_users(id) ON DELETE RESTRICT,
  CONSTRAINT notification_events_event_id_not_blank CHECK (
    event_id IS NULL OR length(btrim(event_id)) > 0
  ),
  CONSTRAINT notification_events_metadata_object_check CHECK (jsonb_typeof(metadata) = 'object'),
  CONSTRAINT notification_events_received_clock_skew_check CHECK (
    received_at >= occurred_at - interval '5 minutes'
  ),
  CONSTRAINT notification_events_interaction_identity_check CHECK (
    event_type NOT IN ('displayed', 'opened', 'clicked', 'dismissed', 'unsubscribed')
    OR num_nonnulls(push_subscription_id, device_id, external_user_id) > 0
  )
);

CREATE UNIQUE INDEX notification_events_event_id_uq
  ON notification_events (organization_id, event_id)
  WHERE event_id IS NOT NULL;
CREATE INDEX notification_events_notification_type_idx
  ON notification_events (notification_id, event_type, occurred_at);
CREATE INDEX notification_events_organization_occurred_idx
  ON notification_events (organization_id, occurred_at DESC);
CREATE INDEX notification_events_subscription_idx
  ON notification_events (push_subscription_id, occurred_at DESC)
  WHERE push_subscription_id IS NOT NULL;
CREATE INDEX notification_events_device_idx
  ON notification_events (device_id, occurred_at DESC)
  WHERE device_id IS NOT NULL;
CREATE INDEX notification_events_external_user_idx
  ON notification_events (external_user_id, occurred_at DESC)
  WHERE external_user_id IS NOT NULL;
CREATE INDEX notification_events_metadata_gin
  ON notification_events USING gin (metadata);

CREATE TABLE notification_metrics_daily (
  organization_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  metric_date date NOT NULL,
  platform platform_type NOT NULL,
  targeted_count bigint NOT NULL DEFAULT 0,
  attempted_count bigint NOT NULL DEFAULT 0,
  accepted_count bigint NOT NULL DEFAULT 0,
  delivered_count bigint NOT NULL DEFAULT 0,
  failed_count bigint NOT NULL DEFAULT 0,
  invalid_count bigint NOT NULL DEFAULT 0,
  opened_count bigint NOT NULL DEFAULT 0,
  clicked_count bigint NOT NULL DEFAULT 0,
  unique_opened_count bigint NOT NULL DEFAULT 0,
  unique_clicked_count bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_metrics_daily_pkey
    PRIMARY KEY (organization_id, notification_id, metric_date, platform),
  CONSTRAINT notification_metrics_daily_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT notification_metrics_daily_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE RESTRICT,
  CONSTRAINT notification_metrics_daily_nonnegative_check CHECK (
    targeted_count >= 0
    AND attempted_count >= 0
    AND accepted_count >= 0
    AND delivered_count >= 0
    AND failed_count >= 0
    AND invalid_count >= 0
    AND opened_count >= 0
    AND clicked_count >= 0
    AND unique_opened_count >= 0
    AND unique_clicked_count >= 0
  ),
  CONSTRAINT notification_metrics_daily_consistency_check CHECK (
    accepted_count <= attempted_count
    AND delivered_count <= accepted_count
    AND failed_count <= attempted_count
    AND invalid_count <= failed_count
    AND unique_opened_count <= opened_count
    AND unique_clicked_count <= clicked_count
  )
);

CREATE TABLE audience_metrics_daily (
  organization_id uuid NOT NULL,
  metric_date date NOT NULL,
  platform platform_type NOT NULL,
  active_subscriptions bigint NOT NULL DEFAULT 0,
  new_subscriptions bigint NOT NULL DEFAULT 0,
  unsubscribed bigint NOT NULL DEFAULT 0,
  invalidated bigint NOT NULL DEFAULT 0,
  active_devices_30d bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audience_metrics_daily_pkey
    PRIMARY KEY (organization_id, metric_date, platform),
  CONSTRAINT audience_metrics_daily_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT audience_metrics_daily_nonnegative_check CHECK (
    active_subscriptions >= 0
    AND new_subscriptions >= 0
    AND unsubscribed >= 0
    AND invalidated >= 0
    AND active_devices_30d >= 0
  )
);
