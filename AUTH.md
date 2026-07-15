# AUTH.md

**Project:** HalkTV Notification Platform  
**Version:** 1.0.0  
**Authentication model:** Password + MFA, scoped API keys, short-lived JWT  
**Authorization model:** Organization-scoped RBAC

---

## 1. Security Goals

The authentication system must prevent:

- Unauthorized notification sends
- Account takeover
- Session replay
- Refresh-token reuse
- API key leakage
- Privilege escalation
- Cross-organization access
- Brute-force login attempts
- CSRF against browser sessions
- Untraceable administrative actions

No single stolen browser token should allow indefinite access.

---

## 2. Actors

- Owner: full authority and organization ownership
- Admin: user, settings and provider administration
- Editor: drafts and test sends
- Approver: approval/rejection
- Viewer: read-only access
- API operator: CMS server-to-server access
- Worker: internal service identity

---

## 3. Password Policy

Minimum:

- 12 characters
- Compromised-password screening
- No forced periodic rotation without cause
- Password reset after confirmed compromise
- Argon2id hashing
- Unique salt per password
- Server-side pepper stored outside PostgreSQL

Suggested Argon2id baseline:

```text
memory: 64–128 MiB
iterations: 3
parallelism: 1–2
```

Tune against production hardware.

Password values and reset tokens must never be logged.

---

## 4. Access Tokens

JWT access tokens:

- Lifetime: 15 minutes
- Algorithm: asymmetric signing, preferably EdDSA or RS256
- `kid` header for key rotation
- Validated issuer and audience
- No sensitive user data
- Revocation is normally handled through short expiry

Required claims:

```json
{
  "iss": "https://bildirim-api.halktv.com.tr",
  "aud": "halktv-notification-admin",
  "sub": "user-uuid",
  "org": "organization-uuid",
  "sid": "session-uuid",
  "roles": ["editor"],
  "permissionsVersion": 12,
  "iat": 1784010000,
  "exp": 1784010900,
  "jti": "uuid"
}
```

Do not store access tokens in localStorage.

Admin Panel should keep access tokens in memory and use a secure refresh mechanism.

---

## 5. Refresh Tokens

Refresh tokens are opaque random values with at least 256 bits of entropy.

Rules:

- Store only a hash
- Rotate on every refresh
- Track session family
- Detect token reuse
- Revoke the entire family on reuse
- Maximum absolute lifetime: 30 days
- Idle lifetime: 7 days
- Require reauthentication for sensitive actions

Browser transport:

```http
Set-Cookie: refresh_token=...;
HttpOnly;
Secure;
SameSite=Strict;
Path=/api/v1/auth/refresh
```

---

## 6. MFA

### 6.1 Required users

MFA is mandatory for:

- Owner
- Admin
- Approver
- Any user with `notifications.send`
- Any user with `api_keys.manage`
- Any user with `settings.manage`

### 6.2 Supported methods

Initial release:

- TOTP
- Recovery codes

Future:

- WebAuthn/passkeys
- Hardware security keys

### 6.3 TOTP storage

TOTP secret is encrypted using application-level envelope encryption.

The API returns the raw secret only during setup and never again.

### 6.4 Recovery codes

- Generate 10 single-use codes
- Show once
- Store only hashes
- Regeneration invalidates all prior codes

---

## 7. Login Flow

```mermaid
sequenceDiagram
  participant U as User
  participant P as Admin Panel
  participant A as API
  participant DB as PostgreSQL
  participant R as Redis

  U->>P: Email + password
  P->>A: POST /auth/login
  A->>R: Rate-limit check
  A->>DB: Load user and password hash
  A->>A: Verify Argon2id
  A->>A: Require MFA when configured
  U->>P: TOTP
  P->>A: Login with MFA code
  A->>DB: Create session with refresh hash
  A-->>P: Access token + secure refresh cookie
  A->>DB: Append audit/security event
```

Generic login failures must not disclose whether the email exists.

---

## 8. Step-Up Authentication

Sensitive operations require recent authentication:

- Creating or rotating API keys
- Changing provider settings
- Viewing recovery codes
- Disabling MFA
- Sending to more than configured recipient threshold
- Breaking-news send
- Changing roles
- Purging subscriber data

Step-up proof expires after 10 minutes.

A confirmation token must bind:

- user ID
- session ID
- action
- resource ID
- estimated recipient count
- expiration

---

## 9. RBAC

Authorization uses explicit permissions, not role-name checks.

Example:

```typescript
@RequirePermissions('notifications.send')
@Post(':id/send')
sendNotification() {}
```

The service layer must repeat critical authorization checks.

Permission cache:

- Redis cache keyed by user and permissions version
- Invalidated on role/permission change
- Database is authoritative

Default role concepts:

| Role         | Main permissions               |
| ------------ | ------------------------------ |
| Owner        | All                            |
| Admin        | Users/settings/providers/audit |
| Editor       | Read/create/edit/test          |
| Approver     | Read/approve/reject            |
| Viewer       | Read                           |
| API Operator | Scoped API operations          |

---

## 10. Dual Control

When enabled:

- Notification creator cannot approve their own breaking-news send
- Recipient counts over threshold require approval
- The approval is tied to the exact notification version
- Editing after approval invalidates approval
- Send endpoint verifies approved version

No approval may be reused for a modified notification.

---

## 11. API Key Authentication

Format:

```text
hktv_live_<public-prefix>_<secret>
```

Store:

- Key prefix
- Hash/HMAC of full key
- Scopes
- Allowed IPs
- Expiry
- Last used time

Header:

```http
Authorization: Bearer hktv_live_...
```

or:

```http
X-API-Key: hktv_live_...
```

Rules:

- API keys cannot access interactive account endpoints
- No wildcard scope by default
- Production keys must have expiry or documented exception
- Rotation supports an overlap window
- Every use is attributable in audit logs

---

## 12. Service Authentication

API, worker and scheduler communicate over a private network.

Options:

1. mTLS between services
2. Short-lived workload identity tokens
3. Internal HMAC only as fallback

Static shared secrets are not preferred.

Workers must not expose public HTTP endpoints except authenticated health/metrics endpoints.

---

## 13. CSRF and Browser Security

When cookies are used:

- `SameSite=Strict`
- CSRF token for state-changing browser endpoints
- Origin and Referer validation
- CORS allowlist
- No wildcard origins with credentials
- Content Security Policy
- Frame ancestors denied
- Secure and HttpOnly cookies

Admin Panel CSP should deny arbitrary script sources.

---

## 14. Rate Limiting and Lockout

Login defenses:

- 5 failed attempts per 15 minutes
- Progressive delays
- Temporary account lock after repeated failures
- IP and account dimensions
- Security event on suspicious distribution
- CAPTCHA only as escalation, not first-line control

Do not permanently lock users based only on unauthenticated requests.

---

## 15. Password Reset

Reset token:

- 256-bit random
- Stored as hash
- Single-use
- 30-minute expiry
- Invalidates existing sessions after success
- Requires MFA recovery for privileged accounts where possible

Responses must prevent account enumeration.

---

## 16. Session Management UI

Users can view:

- Device/browser
- Approximate IP
- First seen
- Last used
- Current session marker

Actions:

- Revoke selected session
- Revoke all other sessions
- Reauthenticate before revoking current privileged session

---

## 17. Audit Requirements

Log:

- Login success/failure
- MFA enrollment/removal
- Recovery code use
- Password change/reset
- Session revocation
- Token reuse detection
- API key creation/rotation/revocation
- Role and permission changes
- IP allowlist rejection
- Step-up success/failure

Never log raw credentials, TOTP codes or tokens.

---

## 18. Threat Controls

| Threat               | Control                                        |
| -------------------- | ---------------------------------------------- |
| Credential stuffing  | Rate limits, breached-password check, MFA      |
| Session theft        | Short access lifetime, secure cookie, rotation |
| Refresh replay       | Family-based reuse detection                   |
| Insider misuse       | RBAC, dual control, immutable audit            |
| API key leakage      | Hashing, scopes, IP allowlist, expiry          |
| CSRF                 | SameSite, CSRF token, Origin validation        |
| XSS token theft      | In-memory access token, CSP                    |
| Privilege escalation | Permission checks in controller and service    |
| Tenant escape        | Organization filter/RLS                        |
| Brute force MFA      | Separate MFA rate limit                        |

---

## 19. Authentication Tests

Required automated tests:

- Correct password succeeds
- Incorrect password returns generic error
- Disabled/locked user cannot login
- MFA is mandatory for privileged user
- Invalid TOTP is rate limited
- Refresh token rotates
- Reused refresh token revokes family
- Expired refresh token fails
- API key scope enforcement
- IP allowlist enforcement
- Role change invalidates permission cache
- Self-approval is rejected when dual control applies
- Audit record is created for sensitive actions
- Cross-organization access is denied

---

## 20. Codex Implementation Prompt

```text
Read AGENTS.md, docs/DATABASE.md, docs/API_SPEC.md and docs/AUTH.md.

Implement the authentication and authorization module only.

Requirements:
- NestJS with Fastify.
- Argon2id password hashing.
- 15-minute asymmetric JWT access tokens.
- Opaque refresh tokens with rotation and reuse detection.
- HttpOnly Secure SameSite=Strict refresh cookie.
- TOTP MFA and hashed recovery codes.
- Permission-based RBAC.
- API key authentication with scopes and optional IP allowlist.
- Rate limiting and generic authentication errors.
- Immutable audit/security event writes.
- Unit and E2E tests for all flows described in AUTH.md.
- Never store or log plaintext passwords, refresh tokens, TOTP secrets or API keys.
- Do not implement notification provider sending.
```

**End of document**
