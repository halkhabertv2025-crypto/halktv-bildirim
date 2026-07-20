CREATE TYPE "migration_routing_mode" AS ENUM (
  'legacy_only',
  'shadow',
  'canary',
  'new_platform_only',
  'emergency_rollback'
);

CREATE TYPE "migration_import_status" AS ENUM (
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled'
);

CREATE TYPE "migration_record_classification" AS ENUM (
  'directly_reconcilable',
  'requires_application_reregistration',
  'requires_browser_resubscription',
  'invalid',
  'duplicate',
  'unsupported',
  'requires_manual_review'
);

CREATE TYPE "migration_delivery_provider" AS ENUM (
  'legacy_onesignal',
  'new_platform',
  'shadow_only'
);

CREATE TABLE "migration_imports" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL,
  "environment" "device_environment" NOT NULL,
  "source_checksum" char(64) NOT NULL,
  "source_format" varchar(16) NOT NULL,
  "source_label" varchar(255),
  "status" "migration_import_status" NOT NULL DEFAULT 'pending',
  "dry_run" boolean NOT NULL DEFAULT true,
  "strict_mode" boolean NOT NULL DEFAULT true,
  "chunk_size" integer NOT NULL DEFAULT 500,
  "checkpoint_record_id" varchar(190),
  "processed_count" integer NOT NULL DEFAULT 0,
  "imported_count" integer NOT NULL DEFAULT 0,
  "quarantined_count" integer NOT NULL DEFAULT 0,
  "duplicate_count" integer NOT NULL DEFAULT 0,
  "summary" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "started_at" timestamptz(6),
  "completed_at" timestamptz(6),
  "created_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "migration_imports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_imports_source_checksum_ck"
    CHECK ("source_checksum" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "migration_imports_format_ck"
    CHECK ("source_format" IN ('json', 'ndjson', 'csv')),
  CONSTRAINT "migration_imports_chunk_size_ck"
    CHECK ("chunk_size" BETWEEN 1 AND 10000),
  CONSTRAINT "migration_imports_counts_ck"
    CHECK (
      "processed_count" >= 0
      AND "imported_count" >= 0
      AND "quarantined_count" >= 0
      AND "duplicate_count" >= 0
    ),
  CONSTRAINT "migration_imports_lifecycle_ck"
    CHECK (
      ("status" IN ('pending', 'running') AND "completed_at" IS NULL)
      OR ("status" IN ('completed', 'failed', 'cancelled') AND "completed_at" IS NOT NULL)
    ),
  CONSTRAINT "migration_imports_organization_fk"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "migration_imports_source_uq"
  ON "migration_imports" ("organization_id", "environment", "source_checksum", "dry_run");
CREATE INDEX "migration_imports_org_env_idx"
  ON "migration_imports" ("organization_id", "environment", "created_at" DESC);

CREATE TABLE "migration_records" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "import_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "environment" "device_environment" NOT NULL,
  "source_record_id" varchar(190) NOT NULL,
  "identity_fingerprint" char(64) NOT NULL,
  "platform" "platform_type",
  "classification" "migration_record_classification" NOT NULL,
  "reason_codes" text[] NOT NULL DEFAULT ARRAY[]::text[],
  "device_id" uuid,
  "push_subscription_id" uuid,
  "external_user_fingerprint" char(64),
  "app_version" varchar(64),
  "locale" varchar(16),
  "record_timestamp" timestamptz(6),
  "sanitized_metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "reconciled_at" timestamptz(6),
  "created_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "migration_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_records_identity_fingerprint_ck"
    CHECK ("identity_fingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "migration_records_external_user_fingerprint_ck"
    CHECK (
      "external_user_fingerprint" IS NULL
      OR "external_user_fingerprint" ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT "migration_records_reconciliation_ck"
    CHECK (
      ("classification" = 'directly_reconcilable' AND "platform" IS NOT NULL)
      OR "classification" <> 'directly_reconcilable'
    ),
  CONSTRAINT "migration_records_import_fk"
    FOREIGN KEY ("import_id") REFERENCES "migration_imports"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_records_organization_fk"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_records_device_fk"
    FOREIGN KEY ("device_id") REFERENCES "devices"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "migration_records_subscription_fk"
    FOREIGN KEY ("push_subscription_id") REFERENCES "push_subscriptions"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "migration_records_source_uq"
  ON "migration_records" ("import_id", "source_record_id");
CREATE INDEX "migration_records_coverage_idx"
  ON "migration_records" ("organization_id", "environment", "classification");
CREATE INDEX "migration_records_identity_idx"
  ON "migration_records" ("identity_fingerprint");
CREATE INDEX "migration_records_metadata_gin"
  ON "migration_records" USING gin ("sanitized_metadata");

CREATE TABLE "migration_quarantine" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "import_id" uuid NOT NULL,
  "source_record_id" varchar(190) NOT NULL,
  "identity_fingerprint" char(64),
  "error_codes" text[] NOT NULL,
  "sanitized_excerpt" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "migration_quarantine_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_quarantine_identity_fingerprint_ck"
    CHECK (
      "identity_fingerprint" IS NULL
      OR "identity_fingerprint" ~ '^[0-9a-f]{64}$'
    ),
  CONSTRAINT "migration_quarantine_errors_ck"
    CHECK (cardinality("error_codes") > 0),
  CONSTRAINT "migration_quarantine_import_fk"
    FOREIGN KEY ("import_id") REFERENCES "migration_imports"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "migration_quarantine_source_uq"
  ON "migration_quarantine" ("import_id", "source_record_id");
CREATE INDEX "migration_quarantine_import_idx"
  ON "migration_quarantine" ("import_id", "created_at");

CREATE TABLE "migration_routing_configs" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL,
  "environment" "device_environment" NOT NULL,
  "mode" "migration_routing_mode" NOT NULL DEFAULT 'legacy_only',
  "canary_percentage" integer NOT NULL DEFAULT 0,
  "emergency_paused" boolean NOT NULL DEFAULT false,
  "max_audience" integer NOT NULL DEFAULT 1000,
  "acceptance_thresholds" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "rollback_window_ends_at" timestamptz(6),
  "legacy_secret_reference" varchar(500),
  "changed_by_user_id" uuid,
  "version" integer NOT NULL DEFAULT 1,
  "created_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "migration_routing_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_routing_configs_percentage_ck"
    CHECK ("canary_percentage" IN (0, 1, 5, 10, 25, 50, 100)),
  CONSTRAINT "migration_routing_configs_mode_percentage_ck"
    CHECK (
      ("mode" = 'canary' AND "canary_percentage" IN (1, 5, 10, 25, 50))
      OR ("mode" = 'new_platform_only' AND "canary_percentage" = 100)
      OR ("mode" IN ('legacy_only', 'shadow', 'emergency_rollback') AND "canary_percentage" = 0)
    ),
  CONSTRAINT "migration_routing_configs_audience_ck"
    CHECK ("max_audience" > 0),
  CONSTRAINT "migration_routing_configs_version_ck"
    CHECK ("version" > 0),
  CONSTRAINT "migration_routing_configs_thresholds_ck"
    CHECK (jsonb_typeof("acceptance_thresholds") = 'object'),
  CONSTRAINT "migration_routing_configs_organization_fk"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_routing_configs_changed_by_fk"
    FOREIGN KEY ("changed_by_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "migration_routing_configs_org_env_uq"
  ON "migration_routing_configs" ("organization_id", "environment");

CREATE TABLE "migration_cohort_assignments" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL,
  "environment" "device_environment" NOT NULL,
  "identity_fingerprint" char(64) NOT NULL,
  "device_id" uuid,
  "push_subscription_id" uuid,
  "bucket" smallint NOT NULL,
  "internal_test" boolean NOT NULL DEFAULT false,
  "assigned_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "migration_cohort_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_cohort_assignments_identity_ck"
    CHECK ("identity_fingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "migration_cohort_assignments_bucket_ck"
    CHECK ("bucket" BETWEEN 0 AND 99),
  CONSTRAINT "migration_cohort_assignments_target_ck"
    CHECK (num_nonnulls("device_id", "push_subscription_id") >= 1),
  CONSTRAINT "migration_cohort_assignments_organization_fk"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_cohort_assignments_device_fk"
    FOREIGN KEY ("device_id") REFERENCES "devices"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION,
  CONSTRAINT "migration_cohort_assignments_subscription_fk"
    FOREIGN KEY ("push_subscription_id") REFERENCES "push_subscriptions"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "migration_cohort_assignments_identity_uq"
  ON "migration_cohort_assignments" (
    "organization_id",
    "environment",
    "identity_fingerprint"
  );
CREATE INDEX "migration_cohort_assignments_bucket_idx"
  ON "migration_cohort_assignments" ("organization_id", "environment", "bucket");

CREATE TABLE "migration_send_ledger" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL,
  "environment" "device_environment" NOT NULL,
  "notification_id" uuid NOT NULL,
  "push_subscription_id" uuid NOT NULL,
  "identity_fingerprint" char(64) NOT NULL,
  "logical_notification_id" uuid NOT NULL,
  "deduplication_key" char(64) NOT NULL,
  "provider" "migration_delivery_provider" NOT NULL,
  "cohort_percentage" integer NOT NULL,
  "cohort_bucket" smallint NOT NULL,
  "status" varchar(32) NOT NULL DEFAULT 'assigned',
  "assigned_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" timestamptz(6),
  CONSTRAINT "migration_send_ledger_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_send_ledger_identity_ck"
    CHECK ("identity_fingerprint" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "migration_send_ledger_dedupe_ck"
    CHECK ("deduplication_key" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "migration_send_ledger_percentage_ck"
    CHECK ("cohort_percentage" IN (0, 1, 5, 10, 25, 50, 100)),
  CONSTRAINT "migration_send_ledger_bucket_ck"
    CHECK ("cohort_bucket" BETWEEN 0 AND 99),
  CONSTRAINT "migration_send_ledger_status_ck"
    CHECK ("status" IN ('assigned', 'suppressed', 'accepted', 'failed', 'cancelled')),
  CONSTRAINT "migration_send_ledger_shadow_ck"
    CHECK (
      ("provider" = 'shadow_only' AND "status" IN ('assigned', 'suppressed'))
      OR "provider" <> 'shadow_only'
    ),
  CONSTRAINT "migration_send_ledger_organization_fk"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_send_ledger_notification_fk"
    FOREIGN KEY ("notification_id") REFERENCES "notifications"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_send_ledger_subscription_fk"
    FOREIGN KEY ("push_subscription_id") REFERENCES "push_subscriptions"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "migration_send_ledger_logical_identity_uq"
  ON "migration_send_ledger" (
    "organization_id",
    "logical_notification_id",
    "identity_fingerprint"
  );
CREATE UNIQUE INDEX "migration_send_ledger_dedupe_uq"
  ON "migration_send_ledger" ("deduplication_key");
CREATE INDEX "migration_send_ledger_notification_idx"
  ON "migration_send_ledger" ("notification_id", "provider", "status");

CREATE TABLE "migration_acceptance_evidence" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" uuid NOT NULL,
  "environment" "device_environment" NOT NULL,
  "cohort_percentage" integer NOT NULL,
  "accepted" boolean NOT NULL,
  "reviewed_by" varchar(190) NOT NULL,
  "metrics" jsonb NOT NULL,
  "gate_results" jsonb NOT NULL,
  "evidence_reference" varchar(500) NOT NULL,
  "reviewed_at" timestamptz(6) NOT NULL,
  "created_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "migration_acceptance_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_acceptance_evidence_percentage_ck"
    CHECK ("cohort_percentage" IN (1, 5, 10, 25, 50, 100)),
  CONSTRAINT "migration_acceptance_evidence_json_ck"
    CHECK (
      jsonb_typeof("metrics") = 'object'
      AND jsonb_typeof("gate_results") = 'object'
    ),
  CONSTRAINT "migration_acceptance_evidence_reference_ck"
    CHECK ("evidence_reference" ~ '[^[:space:]]'),
  CONSTRAINT "migration_acceptance_evidence_organization_fk"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "migration_acceptance_evidence_review_uq"
  ON "migration_acceptance_evidence" (
    "organization_id",
    "environment",
    "cohort_percentage",
    "reviewed_at"
  );
CREATE INDEX "migration_acceptance_evidence_gate_idx"
  ON "migration_acceptance_evidence" (
    "organization_id",
    "environment",
    "cohort_percentage",
    "accepted"
  );

CREATE TABLE "migration_cutover_events" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "routing_config_id" uuid NOT NULL,
  "organization_id" uuid NOT NULL,
  "environment" "device_environment" NOT NULL,
  "actor_user_id" uuid NOT NULL,
  "action" varchar(80) NOT NULL,
  "previous_mode" "migration_routing_mode" NOT NULL,
  "next_mode" "migration_routing_mode" NOT NULL,
  "previous_percentage" integer NOT NULL,
  "next_percentage" integer NOT NULL,
  "reason" varchar(1000) NOT NULL,
  "step_up_evidence_hash" char(64) NOT NULL,
  "readiness_snapshot" jsonb NOT NULL,
  "affected_counts" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "migration_cutover_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "migration_cutover_events_percentages_ck"
    CHECK (
      "previous_percentage" IN (0, 1, 5, 10, 25, 50, 100)
      AND "next_percentage" IN (0, 1, 5, 10, 25, 50, 100)
    ),
  CONSTRAINT "migration_cutover_events_step_up_ck"
    CHECK ("step_up_evidence_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "migration_cutover_events_reason_ck"
    CHECK ("reason" ~ '[^[:space:]]'),
  CONSTRAINT "migration_cutover_events_json_ck"
    CHECK (
      jsonb_typeof("readiness_snapshot") = 'object'
      AND jsonb_typeof("affected_counts") = 'object'
    ),
  CONSTRAINT "migration_cutover_events_routing_fk"
    FOREIGN KEY ("routing_config_id") REFERENCES "migration_routing_configs"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_cutover_events_organization_fk"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "migration_cutover_events_actor_fk"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX "migration_cutover_events_org_env_idx"
  ON "migration_cutover_events" ("organization_id", "environment", "created_at" DESC);

CREATE OR REPLACE FUNCTION "validate_migration_tenant_consistency"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  expected_org uuid;
  expected_environment "device_environment";
BEGIN
  IF TG_TABLE_NAME = 'migration_records' THEN
    SELECT organization_id, environment
      INTO expected_org, expected_environment
      FROM migration_imports
     WHERE id = NEW.import_id;
  ELSIF TG_TABLE_NAME = 'migration_cohort_assignments' THEN
    IF NEW.device_id IS NOT NULL THEN
      SELECT organization_id, environment
        INTO expected_org, expected_environment
        FROM devices
       WHERE id = NEW.device_id;
    ELSE
      SELECT organization_id, d.environment
        INTO expected_org, expected_environment
        FROM push_subscriptions ps
        JOIN devices d ON d.id = ps.device_id
       WHERE ps.id = NEW.push_subscription_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'migration_send_ledger' THEN
    SELECT ps.organization_id, d.environment
      INTO expected_org, expected_environment
      FROM push_subscriptions ps
      JOIN devices d ON d.id = ps.device_id
     WHERE ps.id = NEW.push_subscription_id;
    IF NOT EXISTS (
      SELECT 1
        FROM notifications n
       WHERE n.id = NEW.notification_id
         AND n.organization_id = NEW.organization_id
    ) THEN
      RAISE EXCEPTION 'migration send ledger notification organization mismatch'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF expected_org IS DISTINCT FROM NEW.organization_id
     OR expected_environment IS DISTINCT FROM NEW.environment THEN
    RAISE EXCEPTION 'migration organization or environment mismatch'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "migration_records_tenant_consistency_trg"
BEFORE INSERT OR UPDATE ON "migration_records"
FOR EACH ROW EXECUTE FUNCTION "validate_migration_tenant_consistency"();

CREATE TRIGGER "migration_cohorts_tenant_consistency_trg"
BEFORE INSERT OR UPDATE ON "migration_cohort_assignments"
FOR EACH ROW EXECUTE FUNCTION "validate_migration_tenant_consistency"();

CREATE TRIGGER "migration_send_ledger_tenant_consistency_trg"
BEFORE INSERT OR UPDATE ON "migration_send_ledger"
FOR EACH ROW EXECUTE FUNCTION "validate_migration_tenant_consistency"();

CREATE OR REPLACE FUNCTION "prevent_migration_cutover_event_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'migration cutover events are append-only'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "migration_cutover_events_immutable_trg"
BEFORE UPDATE OR DELETE ON "migration_cutover_events"
FOR EACH ROW EXECUTE FUNCTION "prevent_migration_cutover_event_mutation"();
