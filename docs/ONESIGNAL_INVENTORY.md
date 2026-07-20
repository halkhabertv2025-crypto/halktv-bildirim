# OneSignal inventory

The inventory tool reads an operator-supplied JSON, NDJSON, or CSV export. It
does not call OneSignal. Files must identify one organization and environment
per record. Production files remain read-only unless the explicit import
confirmation is supplied.

```text
pnpm migration:inventory --input <sanitized-export>
pnpm migration:inspect --input <sanitized-export>
pnpm migration:dry-run --input <sanitized-export>
```

Required columns are `record_id`, `organization_id`, `environment`, and
`platform`. Supported optional columns are documented by the template below.
Strict mode rejects every unknown column.

```json
{
  "record_id": "operator-assigned-non-secret-id",
  "organization_id": "UUID",
  "environment": "development|staging|production",
  "platform": "web|android|ios",
  "onesignal_app_id": "non-secret-application-id",
  "active": true,
  "installation_id": "stable-application-installation-id",
  "external_user_id": "operator-supplied-external-id",
  "tags": {},
  "topics": [],
  "segments": [],
  "browser_origin": "https://www.example.test",
  "service_worker_path": "/push-service-worker.js",
  "service_worker_scope": "/",
  "permission_prompt": "user_initiated",
  "mobile_sdk": "operator-observed-version",
  "app_version": "operator-observed-version",
  "sdk_version": "operator-observed-version",
  "locale": "tr-TR",
  "timestamp": "2026-07-18T00:00:00Z"
}
```

Push values may be supplied only through the protected, temporary operator
input. They are validated and fingerprinted in memory, never copied into
migration records, reports, logs, quarantine excerpts, or Admin responses.
Files containing REST keys, authorization headers, private keys, or service
account material are rejected. Delete protected temporary input according to
the approved data-handling policy after checksum evidence is retained.

The output reports application IDs, platforms, counts, external-ID coverage,
topic/tag/segment shape, browser origin, Service Worker path/scope,
permission-prompt behavior, mobile SDK metadata, environment separation,
duplicates, invalid rows, timestamp coverage, and locale coverage. Every row is
classified as one of:

- `directly_reconcilable`
- `requires_application_reregistration`
- `requires_browser_resubscription`
- `invalid`
- `duplicate`
- `unsupported`
- `requires_manual_review`

An existing web subscriber is never called retained merely because an endpoint
exists. Origin, Service Worker path, scope, and complete PushSubscription
material must match the reviewed production configuration.
