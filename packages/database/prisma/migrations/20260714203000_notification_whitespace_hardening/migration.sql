BEGIN;

ALTER TABLE notifications
  DROP CONSTRAINT notifications_title_not_blank,
  DROP CONSTRAINT notifications_body_not_blank,
  ADD CONSTRAINT notifications_title_not_blank CHECK (title ~ '[^[:space:]]'),
  ADD CONSTRAINT notifications_body_not_blank CHECK (body ~ '[^[:space:]]');

ALTER TABLE notification_localizations
  DROP CONSTRAINT notification_localizations_title_not_blank,
  DROP CONSTRAINT notification_localizations_body_not_blank,
  ADD CONSTRAINT notification_localizations_title_not_blank CHECK (
    title ~ '[^[:space:]]'
  ),
  ADD CONSTRAINT notification_localizations_body_not_blank CHECK (
    body ~ '[^[:space:]]'
  );

ALTER TABLE templates
  DROP CONSTRAINT templates_title_not_blank,
  DROP CONSTRAINT templates_body_not_blank,
  ADD CONSTRAINT templates_title_not_blank CHECK (title_template ~ '[^[:space:]]'),
  ADD CONSTRAINT templates_body_not_blank CHECK (body_template ~ '[^[:space:]]');

COMMIT;
