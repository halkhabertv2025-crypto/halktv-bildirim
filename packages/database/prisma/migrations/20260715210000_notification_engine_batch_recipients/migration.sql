CREATE TABLE delivery_batch_recipients (
  delivery_batch_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  push_subscription_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delivery_batch_recipients_pk
    PRIMARY KEY (delivery_batch_id, push_subscription_id),
  CONSTRAINT delivery_batch_recipients_notification_subscription_uq
    UNIQUE (notification_id, push_subscription_id),
  CONSTRAINT delivery_batch_recipients_batch_fk
    FOREIGN KEY (delivery_batch_id) REFERENCES delivery_batches(id) ON DELETE CASCADE,
  CONSTRAINT delivery_batch_recipients_notification_fk
    FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE,
  CONSTRAINT delivery_batch_recipients_organization_fk
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT,
  CONSTRAINT delivery_batch_recipients_subscription_fk
    FOREIGN KEY (push_subscription_id) REFERENCES push_subscriptions(id) ON DELETE RESTRICT
);

CREATE INDEX delivery_batch_recipients_subscription_idx
  ON delivery_batch_recipients (push_subscription_id);
CREATE INDEX delivery_batch_recipients_organization_notification_idx
  ON delivery_batch_recipients (organization_id, notification_id);

CREATE FUNCTION validate_delivery_batch_recipient_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  batch_notification_id uuid;
  notification_organization_id uuid;
  subscription_organization_id uuid;
BEGIN
  SELECT notification_id
    INTO batch_notification_id
    FROM delivery_batches
   WHERE id = NEW.delivery_batch_id;

  SELECT organization_id
    INTO notification_organization_id
    FROM notifications
   WHERE id = NEW.notification_id;

  SELECT organization_id
    INTO subscription_organization_id
    FROM push_subscriptions
   WHERE id = NEW.push_subscription_id;

  IF batch_notification_id IS DISTINCT FROM NEW.notification_id
     OR notification_organization_id IS DISTINCT FROM NEW.organization_id
     OR subscription_organization_id IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'delivery batch recipient organization/notification scope mismatch'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER delivery_batch_recipients_scope_trigger
BEFORE INSERT OR UPDATE ON delivery_batch_recipients
FOR EACH ROW EXECUTE FUNCTION validate_delivery_batch_recipient_scope();
