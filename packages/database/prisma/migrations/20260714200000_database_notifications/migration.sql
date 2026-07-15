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
CREATE TYPE notification_priority AS ENUM ('low', 'normal', 'high', 'breaking');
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
CREATE TYPE approval_status AS ENUM ('pending', 'approved', 'rejected', 'cancelled');
CREATE TYPE template_status AS ENUM ('active', 'archived');

CREATE TABLE templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name varchar(160) NOT NULL,
  slug varchar(80) NOT NULL,
  status template_status NOT NULL DEFAULT 'active',
  title_template varchar(160) NOT NULL,
  body_template varchar(500) NOT NULL,
  image_url_template varchar(2048),
  click_url_template varchar(2048),
  custom_data_template jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT templates_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT templates_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT templates_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT templates_slug_not_blank CHECK (length(btrim(slug)) > 0),
  CONSTRAINT templates_title_not_blank CHECK (length(btrim(title_template)) > 0),
  CONSTRAINT templates_body_not_blank CHECK (length(btrim(body_template)) > 0),
  CONSTRAINT templates_custom_data_object_check CHECK (
    jsonb_typeof(custom_data_template) = 'object'
  )
);

CREATE UNIQUE INDEX templates_org_slug_uq
  ON templates (organization_id, lower(slug))
  WHERE deleted_at IS NULL;

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  external_id varchar(190),
  idempotency_key varchar(190),
  status notification_status NOT NULL DEFAULT 'draft',
  priority notification_priority NOT NULL DEFAULT 'normal',
  title varchar(160) NOT NULL,
  body varchar(500) NOT NULL,
  image_url varchar(2048),
  click_url varchar(2048),
  icon_url varchar(2048),
  badge_url varchar(2048),
  category varchar(80),
  locale varchar(16) NOT NULL DEFAULT 'tr-TR',
  custom_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  ttl_seconds integer NOT NULL DEFAULT 21600,
  collapse_key varchar(128),
  require_interaction boolean NOT NULL DEFAULT false,
  silent boolean NOT NULL DEFAULT false,
  mutable_content boolean NOT NULL DEFAULT false,
  content_available boolean NOT NULL DEFAULT false,
  expected_recipient_count bigint,
  final_recipient_count bigint,
  created_by_user_id uuid NOT NULL,
  approved_by_user_id uuid,
  approved_at timestamptz,
  scheduled_at timestamptz,
  queued_at timestamptz,
  send_started_at timestamptz,
  send_completed_at timestamptz,
  cancelled_at timestamptz,
  cancellation_reason varchar(500),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT notifications_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT notifications_approved_by_fk
    FOREIGN KEY (approved_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT notifications_external_id_not_blank CHECK (
    external_id IS NULL OR length(btrim(external_id)) > 0
  ),
  CONSTRAINT notifications_idempotency_key_not_blank CHECK (
    idempotency_key IS NULL OR length(btrim(idempotency_key)) > 0
  ),
  CONSTRAINT notifications_title_not_blank CHECK (length(btrim(title)) > 0),
  CONSTRAINT notifications_body_not_blank CHECK (length(btrim(body)) > 0),
  CONSTRAINT notifications_locale_not_blank CHECK (length(btrim(locale)) > 0),
  CONSTRAINT notifications_ttl_check CHECK (ttl_seconds BETWEEN 0 AND 2419200),
  CONSTRAINT notifications_recipient_counts_check CHECK (
    (expected_recipient_count IS NULL OR expected_recipient_count >= 0)
    AND (final_recipient_count IS NULL OR final_recipient_count >= 0)
  ),
  CONSTRAINT notifications_version_check CHECK (version > 0),
  CONSTRAINT notifications_custom_data_object_check CHECK (jsonb_typeof(custom_data) = 'object'),
  CONSTRAINT notifications_state_timestamps_check CHECK (
    (status <> 'scheduled' OR scheduled_at IS NOT NULL)
    AND (approved_at IS NULL OR approved_by_user_id IS NOT NULL)
    AND (status <> 'cancelled' OR cancelled_at IS NOT NULL)
    AND (
      status NOT IN ('completed', 'partially_failed', 'failed')
      OR send_started_at IS NOT NULL
    )
  )
);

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

CREATE TABLE notification_localizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL,
  locale varchar(16) NOT NULL,
  title varchar(160) NOT NULL,
  body varchar(500) NOT NULL,
  image_url varchar(2048),
  click_url varchar(2048),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_localizations_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
  CONSTRAINT notification_localizations_locale_not_blank CHECK (length(btrim(locale)) > 0),
  CONSTRAINT notification_localizations_title_not_blank CHECK (length(btrim(title)) > 0),
  CONSTRAINT notification_localizations_body_not_blank CHECK (length(btrim(body)) > 0),
  CONSTRAINT notification_localizations_uq UNIQUE (notification_id, locale)
);

CREATE TABLE notification_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL,
  target_type target_type NOT NULL,
  include boolean NOT NULL DEFAULT true,
  platform platform_type,
  topic_id uuid,
  segment_id uuid,
  device_id uuid,
  external_user_id uuid,
  value jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_targets_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
  CONSTRAINT notification_targets_topic_fk
    FOREIGN KEY (topic_id) REFERENCES topics(id) ON DELETE RESTRICT,
  CONSTRAINT notification_targets_segment_fk
    FOREIGN KEY (segment_id) REFERENCES segments(id) ON DELETE RESTRICT,
  CONSTRAINT notification_targets_device_fk
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE RESTRICT,
  CONSTRAINT notification_targets_external_user_fk
    FOREIGN KEY (external_user_id) REFERENCES external_users(id) ON DELETE RESTRICT,
  CONSTRAINT notification_targets_exactly_one_target CHECK (
    (
      target_type = 'all'
      AND num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 0
    )
    OR (
      target_type = 'platform'
      AND platform IS NOT NULL
      AND num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 1
    )
    OR (
      target_type = 'topic'
      AND topic_id IS NOT NULL
      AND num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 1
    )
    OR (
      target_type = 'segment'
      AND segment_id IS NOT NULL
      AND num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 1
    )
    OR (
      target_type = 'device'
      AND device_id IS NOT NULL
      AND num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 1
    )
    OR (
      target_type = 'external_user'
      AND external_user_id IS NOT NULL
      AND num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 1
    )
    OR (
      target_type = 'test_group'
      AND value IS NOT NULL
      AND jsonb_typeof(value) = 'object'
      AND num_nonnulls(platform, topic_id, segment_id, device_id, external_user_id, value) = 1
    )
  )
);

CREATE INDEX notification_targets_notification_idx
  ON notification_targets (notification_id);
CREATE INDEX notification_targets_segment_idx
  ON notification_targets (segment_id)
  WHERE segment_id IS NOT NULL;

CREATE TABLE notification_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL,
  requested_by_user_id uuid NOT NULL,
  reviewer_user_id uuid,
  status approval_status NOT NULL DEFAULT 'pending',
  comment varchar(1000),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CONSTRAINT notification_approvals_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
  CONSTRAINT notification_approvals_requested_by_fk
    FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT notification_approvals_reviewer_fk
    FOREIGN KEY (reviewer_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT notification_approvals_decision_check CHECK (
    (status = 'pending' AND reviewer_user_id IS NULL AND decided_at IS NULL)
    OR (
      status IN ('approved', 'rejected')
      AND reviewer_user_id IS NOT NULL
      AND decided_at IS NOT NULL
    )
    OR (status = 'cancelled' AND decided_at IS NOT NULL)
  ),
  CONSTRAINT notification_approvals_decided_after_request_check CHECK (
    decided_at IS NULL OR decided_at >= requested_at
  )
);

CREATE INDEX notification_approvals_notification_idx
  ON notification_approvals (notification_id, requested_at DESC);
CREATE UNIQUE INDEX notification_approvals_pending_uq
  ON notification_approvals (notification_id)
  WHERE status = 'pending';

CREATE TABLE notification_test_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name varchar(160) NOT NULL,
  device_id uuid NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_test_recipients_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT notification_test_recipients_device_fk
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE RESTRICT,
  CONSTRAINT notification_test_recipients_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT notification_test_recipients_name_not_blank CHECK (length(btrim(name)) > 0),
  CONSTRAINT notification_test_recipients_uq UNIQUE (organization_id, name, device_id)
);

CREATE TABLE notification_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  job_type varchar(64) NOT NULL,
  status job_status NOT NULL DEFAULT 'pending',
  priority smallint NOT NULL,
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  locked_by varchar(190),
  locked_at timestamptz,
  last_error_code varchar(120),
  last_error_message varchar(2000),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_jobs_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
  CONSTRAINT notification_jobs_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT notification_jobs_type_not_blank CHECK (length(btrim(job_type)) > 0),
  CONSTRAINT notification_jobs_priority_check CHECK (priority BETWEEN 1 AND 100),
  CONSTRAINT notification_jobs_attempts_check CHECK (
    attempts >= 0 AND max_attempts > 0 AND attempts <= max_attempts
  ),
  CONSTRAINT notification_jobs_lock_pair_check CHECK (
    (locked_by IS NULL AND locked_at IS NULL)
    OR (locked_by IS NOT NULL AND locked_at IS NOT NULL)
  )
);

CREATE INDEX notification_jobs_pickup_idx
  ON notification_jobs (status, scheduled_for, priority DESC)
  WHERE status IN ('pending', 'queued');
CREATE INDEX notification_jobs_notification_idx
  ON notification_jobs (notification_id);
CREATE UNIQUE INDEX notification_jobs_unique_type_uq
  ON notification_jobs (notification_id, job_type)
  WHERE status NOT IN ('failed', 'cancelled');

CREATE TABLE delivery_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL,
  provider_config_id uuid NOT NULL,
  platform platform_type NOT NULL,
  batch_number integer NOT NULL,
  recipient_count integer NOT NULL,
  status job_status NOT NULL DEFAULT 'pending',
  queue_job_id varchar(190),
  checksum char(64) NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delivery_batches_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
  CONSTRAINT delivery_batches_provider_config_fk
    FOREIGN KEY (provider_config_id) REFERENCES provider_configs(id) ON DELETE RESTRICT,
  CONSTRAINT delivery_batches_batch_number_check CHECK (batch_number > 0),
  CONSTRAINT delivery_batches_recipient_count_check CHECK (recipient_count > 0),
  CONSTRAINT delivery_batches_attempts_check CHECK (attempts >= 0),
  CONSTRAINT delivery_batches_queue_job_id_not_blank CHECK (
    queue_job_id IS NULL OR length(btrim(queue_job_id)) > 0
  ),
  CONSTRAINT delivery_batches_checksum_check CHECK (checksum ~ '^[0-9a-f]{64}$'),
  CONSTRAINT delivery_batches_notification_number_uq
    UNIQUE (notification_id, platform, batch_number)
);

CREATE INDEX delivery_batches_status_idx ON delivery_batches (status, created_at);
CREATE INDEX delivery_batches_provider_config_idx ON delivery_batches (provider_config_id);
CREATE INDEX delivery_batches_notification_idx ON delivery_batches (notification_id);

ALTER TABLE segment_snapshots
  ADD CONSTRAINT segment_snapshots_notification_fk
  FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE SET NULL;
