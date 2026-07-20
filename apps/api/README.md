# API

## Authentication and security

The API exposes password authentication under `/api/v1/auth`: login, refresh, logout,
logout-all, current-user details, session listing and revocation, and password change.
Access tokens are short-lived RS256 JWTs. Refresh tokens are opaque values held only in an
HttpOnly, SameSite=Strict cookie and stored in PostgreSQL as HMAC-SHA-256 hashes. Refresh
rotation uses session families; reuse revokes the active family and records audit and security
events.

Required authentication settings are documented in the root `.env.example`. Production must
provide separate private/public JWT key material (or paths), strong password and refresh-token
secrets, an explicit Admin Panel origin allowlist, and secure cookies.

For a development-only administrator, set `AUTH_CREATE_USER_PASSWORD` in the process
environment and run:

```text
pnpm --filter @pulse/api auth:create-user --email admin@example.test --display-name "Local Admin" --role owner
```

The command is disabled in production, assigns an existing role transactionally, refuses an
active duplicate email, never prints the password, and creates audit/security records. It does
not create or seed a default credential.

Auth Phase 2 adds encrypted TOTP enrollment, hashed single-use recovery codes, MFA assurance
on sessions and access tokens, action-bound step-up tokens, scoped API keys, CIDR allowlists,
and security-event views. TOTP accepts the current 30-second interval and, by default, one
adjacent interval (`MFA_TOTP_WINDOW=1`). Lower this to `0` where clocks are tightly managed.

Interactive endpoints include:

- `/api/v1/auth/mfa/totp/setup`, `/verify`, and `/disable`
- `/api/v1/auth/mfa/recovery-codes/regenerate` and `/recovery-code/verify`
- `/api/v1/auth/mfa/status`
- `/api/v1/auth/step-up/password` and `/mfa`
- `/api/v1/auth/sessions` and `/api/v1/auth/sessions/:sessionId`
- `/api/v1/security-events` and `/api/v1/security-events/:id/acknowledge`
- `/api/v1/api-keys` plus get, rotate, revoke, and delete operations

API keys use `hktv_live_<prefix>_<secret>`. Only the keyed HMAC is persisted and plaintext is
returned only on create or rotation. Rotation is atomic and immediately invalidates the old
secret; no overlap window is enabled. API keys cannot call interactive `/auth` endpoints.
Key-specific CIDRs and enabled organization `applies_to_api` entries are both enforced. The
application trusts forwarded client addresses only when the direct peer matches
`TRUSTED_PROXY_CIDRS`; IPv4 and IPv6 are supported.

Privileged user operations require a session whose signed access token and durable session row
both carry MFA assurance. Creating and rotating API keys additionally requires a one-time,
10-minute step-up token bound to the user, organization, session, action, and resource.

Production configuration must use independently generated values for `MFA_ENCRYPTION_KEY`,
`MFA_RECOVERY_HMAC_SECRET`, and `API_KEY_HMAC_SECRET`. Never reuse JWT, password-pepper, or
refresh-token material for these values.

## Provider delivery and SDK APIs

Public, rate-limited SDK routes register encrypted mobile/browser subscriptions, reconcile topic
preferences, return only public VAPID configuration, and accept notification events only with a
short-lived token bound to the notification, device, subscription, and organization. Administrative
device, subscription, provider, and provider-health routes remain permission protected.

Provider SDKs are imported only by the worker. The API fingerprints destinations and stores
subscription values as A256GCM JWE envelopes. Provider tests require a marked test recipient,
explicit confirmation and audit, and are disabled unless `PROVIDER_TEST_MODE=true`.

## Container and health operation

`apps/api/Dockerfile` builds compiled production output and runs it as UID 10001.
The container entrypoint loads only explicit `*_FILE` secrets and never prints
their values. SIGTERM is handled through Nest shutdown and the container has a
process-only health check.

- Liveness: `GET /api/v1/health/live`
- Readiness: `GET /api/v1/health/ready`
- Network-restricted metrics: `GET /api/v1/internal/metrics`

Readiness fails for PostgreSQL, Prisma migration, Redis, or production provider
metadata problems. It never contacts provider networks. In staging/production,
Fastify emits structured JSON logs with credential, cookie, token, push
destination, key, and ciphertext redaction.
