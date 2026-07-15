CREATE TYPE webhook_delivery_status AS ENUM (
  'pending',
  'success',
  'failed',
  'abandoned'
);

CREATE TABLE webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name varchar(160) NOT NULL,
  url varchar(2048) NOT NULL,
  event_types text[] NOT NULL,
  signing_secret_ciphertext bytea NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  timeout_ms integer NOT NULL,
  max_attempts integer NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT webhook_endpoints_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT webhook_endpoints_created_by_fk
    FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT webhook_endpoints_name_not_blank CHECK (name ~ '[^[:space:]]'),
  CONSTRAINT webhook_endpoints_url_not_blank CHECK (url ~ '[^[:space:]]'),
  CONSTRAINT webhook_endpoints_event_types_check CHECK (
    cardinality(event_types) > 0
    AND array_position(event_types, NULL) IS NULL
  ),
  CONSTRAINT webhook_endpoints_signing_secret_ciphertext_check CHECK (
    octet_length(signing_secret_ciphertext) > 0
  ),
  CONSTRAINT webhook_endpoints_timeout_check CHECK (timeout_ms > 0),
  CONSTRAINT webhook_endpoints_max_attempts_check CHECK (max_attempts > 0)
);

CREATE INDEX webhook_endpoints_enabled_idx
  ON webhook_endpoints (organization_id, enabled)
  WHERE deleted_at IS NULL;

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  webhook_endpoint_id uuid NOT NULL,
  event_type varchar(120) NOT NULL,
  event_id uuid NOT NULL,
  status webhook_delivery_status NOT NULL DEFAULT 'pending',
  attempt_number integer NOT NULL,
  request_body jsonb NOT NULL,
  response_status integer,
  response_body_excerpt varchar(2000),
  error_message varchar(2000),
  next_attempt_at timestamptz,
  attempted_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webhook_deliveries_endpoint_fk
    FOREIGN KEY (webhook_endpoint_id) REFERENCES webhook_endpoints(id) ON DELETE RESTRICT,
  CONSTRAINT webhook_deliveries_event_type_not_blank CHECK (
    event_type ~ '[^[:space:]]'
  ),
  CONSTRAINT webhook_deliveries_attempt_number_check CHECK (attempt_number > 0),
  CONSTRAINT webhook_deliveries_request_body_object_check CHECK (
    jsonb_typeof(request_body) = 'object'
  ),
  CONSTRAINT webhook_deliveries_response_status_check CHECK (
    response_status IS NULL OR response_status BETWEEN 100 AND 599
  ),
  CONSTRAINT webhook_deliveries_response_body_not_blank CHECK (
    response_body_excerpt IS NULL OR response_body_excerpt ~ '[^[:space:]]'
  ),
  CONSTRAINT webhook_deliveries_error_message_not_blank CHECK (
    error_message IS NULL OR error_message ~ '[^[:space:]]'
  ),
  CONSTRAINT webhook_deliveries_completed_after_attempt_check CHECK (
    completed_at IS NULL
    OR (attempted_at IS NOT NULL AND completed_at >= attempted_at)
  ),
  CONSTRAINT webhook_deliveries_next_attempt_check CHECK (
    next_attempt_at IS NULL
    OR attempted_at IS NULL
    OR next_attempt_at >= attempted_at
  )
);

CREATE INDEX webhook_deliveries_retry_idx
  ON webhook_deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'failed');
CREATE INDEX webhook_deliveries_endpoint_idx
  ON webhook_deliveries (webhook_endpoint_id, created_at DESC);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  aggregate_type varchar(120) NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type varchar(120) NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error varchar(2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT outbox_events_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT outbox_events_aggregate_type_not_blank CHECK (
    aggregate_type ~ '[^[:space:]]'
  ),
  CONSTRAINT outbox_events_event_type_not_blank CHECK (event_type ~ '[^[:space:]]'),
  CONSTRAINT outbox_events_payload_object_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT outbox_events_attempts_check CHECK (attempts >= 0),
  CONSTRAINT outbox_events_last_error_not_blank CHECK (
    last_error IS NULL OR last_error ~ '[^[:space:]]'
  ),
  CONSTRAINT outbox_events_published_at_check CHECK (
    published_at IS NULL OR published_at >= occurred_at
  )
);

CREATE INDEX outbox_events_unpublished_idx
  ON outbox_events (created_at)
  WHERE published_at IS NULL;
CREATE INDEX outbox_events_aggregate_idx
  ON outbox_events (aggregate_type, aggregate_id, occurred_at);

CREATE TABLE dead_letter_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  source_queue varchar(160) NOT NULL,
  job_name varchar(160) NOT NULL,
  job_key varchar(190),
  payload jsonb NOT NULL,
  error_code varchar(160),
  error_message varchar(4000) NOT NULL,
  stack_trace text,
  attempts integer NOT NULL,
  failed_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolved_by_user_id uuid,
  resolution_note varchar(1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dead_letter_items_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT dead_letter_items_resolved_by_fk
    FOREIGN KEY (resolved_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT dead_letter_items_source_queue_not_blank CHECK (
    source_queue ~ '[^[:space:]]'
  ),
  CONSTRAINT dead_letter_items_job_name_not_blank CHECK (job_name ~ '[^[:space:]]'),
  CONSTRAINT dead_letter_items_job_key_not_blank CHECK (
    job_key IS NULL OR job_key ~ '[^[:space:]]'
  ),
  CONSTRAINT dead_letter_items_payload_object_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT dead_letter_items_error_code_not_blank CHECK (
    error_code IS NULL OR error_code ~ '[^[:space:]]'
  ),
  CONSTRAINT dead_letter_items_error_message_not_blank CHECK (
    error_message ~ '[^[:space:]]'
  ),
  CONSTRAINT dead_letter_items_attempts_check CHECK (attempts > 0),
  CONSTRAINT dead_letter_items_resolution_check CHECK (
    (resolved_at IS NULL AND resolved_by_user_id IS NULL AND resolution_note IS NULL)
    OR (
      resolved_at IS NOT NULL
      AND resolved_at >= failed_at
      AND (resolution_note IS NULL OR resolution_note ~ '[^[:space:]]')
    )
  )
);

CREATE INDEX dead_letter_items_open_idx
  ON dead_letter_items (organization_id, failed_at DESC)
  WHERE resolved_at IS NULL;

CREATE TABLE idempotency_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  idempotency_key varchar(190) NOT NULL,
  request_method varchar(16) NOT NULL,
  request_path varchar(500) NOT NULL,
  request_hash char(64) NOT NULL,
  response_status integer,
  response_body jsonb,
  resource_type varchar(120),
  resource_id uuid,
  locked_until timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT idempotency_records_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT idempotency_records_key_not_blank CHECK (
    idempotency_key ~ '[^[:space:]]'
  ),
  CONSTRAINT idempotency_records_method_check CHECK (request_method ~ '^[A-Z]+$'),
  CONSTRAINT idempotency_records_path_not_blank CHECK (
    request_path ~ '[^[:space:]]'
  ),
  CONSTRAINT idempotency_records_request_hash_check CHECK (
    request_hash ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT idempotency_records_response_status_check CHECK (
    response_status IS NULL OR response_status BETWEEN 100 AND 599
  ),
  CONSTRAINT idempotency_records_resource_type_not_blank CHECK (
    resource_type IS NULL OR resource_type ~ '[^[:space:]]'
  ),
  CONSTRAINT idempotency_records_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT idempotency_records_lock_check CHECK (
    locked_until IS NULL OR locked_until <= expires_at
  ),
  CONSTRAINT idempotency_records_key_uq UNIQUE (
    organization_id,
    idempotency_key,
    request_method,
    request_path
  )
);

CREATE INDEX idempotency_records_expiry_idx ON idempotency_records (expires_at);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  actor_user_id uuid,
  actor_api_key_id uuid,
  actor_type varchar(32) NOT NULL,
  action varchar(160) NOT NULL,
  resource_type varchar(120) NOT NULL,
  resource_id uuid,
  request_id uuid,
  ip_address inet,
  user_agent varchar(1024),
  before_state jsonb,
  after_state jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_logs_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT audit_logs_actor_user_fk
    FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT audit_logs_actor_api_key_fk
    FOREIGN KEY (actor_api_key_id) REFERENCES api_keys(id) ON DELETE SET NULL,
  CONSTRAINT audit_logs_single_actor_check CHECK (
    num_nonnulls(actor_user_id, actor_api_key_id) <= 1
  ),
  CONSTRAINT audit_logs_actor_type_not_blank CHECK (actor_type ~ '[^[:space:]]'),
  CONSTRAINT audit_logs_action_not_blank CHECK (action ~ '[^[:space:]]'),
  CONSTRAINT audit_logs_resource_type_not_blank CHECK (
    resource_type ~ '[^[:space:]]'
  ),
  CONSTRAINT audit_logs_before_state_object_check CHECK (
    before_state IS NULL OR jsonb_typeof(before_state) = 'object'
  ),
  CONSTRAINT audit_logs_after_state_object_check CHECK (
    after_state IS NULL OR jsonb_typeof(after_state) = 'object'
  ),
  CONSTRAINT audit_logs_metadata_object_check CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE INDEX audit_logs_org_created_idx
  ON audit_logs (organization_id, created_at DESC);
CREATE INDEX audit_logs_actor_user_idx
  ON audit_logs (actor_user_id, created_at DESC)
  WHERE actor_user_id IS NOT NULL;
CREATE INDEX audit_logs_resource_idx
  ON audit_logs (resource_type, resource_id, created_at DESC);
CREATE INDEX audit_logs_action_idx
  ON audit_logs (organization_id, action, created_at DESC);

CREATE FUNCTION block_audit_logs_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'audit_logs is append-only'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER audit_logs_immutable
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW
EXECUTE FUNCTION block_audit_logs_mutation();

CREATE TABLE security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid,
  user_id uuid,
  event_type varchar(160) NOT NULL,
  severity varchar(16) NOT NULL,
  ip_address inet,
  user_agent varchar(1024),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by_user_id uuid,
  CONSTRAINT security_events_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT security_events_user_fk
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT security_events_acknowledged_by_fk
    FOREIGN KEY (acknowledged_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT security_events_event_type_not_blank CHECK (
    event_type ~ '[^[:space:]]'
  ),
  CONSTRAINT security_events_severity_not_blank CHECK (severity ~ '[^[:space:]]'),
  CONSTRAINT security_events_details_object_check CHECK (jsonb_typeof(details) = 'object'),
  CONSTRAINT security_events_acknowledgement_check CHECK (
    (acknowledged_by_user_id IS NULL OR acknowledged_at IS NOT NULL)
    AND (acknowledged_at IS NULL OR acknowledged_at >= occurred_at)
  )
);

CREATE INDEX security_events_unacknowledged_idx
  ON security_events (severity, occurred_at DESC)
  WHERE acknowledged_at IS NULL;
