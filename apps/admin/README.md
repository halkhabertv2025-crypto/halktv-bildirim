# Pulse Admin Panel

The operational newsroom console is a Next.js 16 application. It uses TanStack
Query for server state, React Hook Form and Zod for forms, and the shared
`@pulse/ui` accessible component library.

## Local startup

1. Copy `.env.example` to `.env` and provide development-only backend secrets.
2. Start PostgreSQL and Redis: `docker compose up -d postgres redis`.
3. Apply migrations and seed roles: `pnpm db:migrate && pnpm db:seed`.
4. Create a development user with `pnpm --filter @pulse/api auth:create-user`.
5. Start the API, worker and Admin Panel with `pnpm dev`.
6. Open `http://localhost:3000/login`.

The public browser configuration is limited to:

```dotenv
NEXT_PUBLIC_API_BASE_URL=http://localhost:3001/api/v1
NEXT_PUBLIC_APP_NAME=Pulse Bildirim Yönetimi
NEXT_PUBLIC_ENVIRONMENT=development
```

No secret belongs in a `NEXT_PUBLIC_` value. The API origin must also be present
in `ALLOWED_ADMIN_ORIGINS`.

## Development roles

The database seed creates owner, admin, editor, approver, viewer and
api_operator roles. Assign roles to development-only identities according to
the workflow being tested. Breaking-news acceptance must be tested with
separate editor and approver identities when exercising the real API.

## Mock-provider workflow

Keep `PUSH_PROVIDER_MODE=mock`. Create a draft, add structured targets, submit
it for independent approval, approve from a distinct account, complete MFA and
step-up, then queue it. The worker writes deterministic terminal delivery
metrics without contacting Firebase or Web Push networks. Never use production
subscriber data in local tests.

## Verification

- Unit/component tests: `pnpm --filter @pulse/admin test`
- Admin integration tests: `pnpm --filter @pulse/admin test:integration`
- Browser tests: `pnpm --filter @pulse/admin test:e2e`
- Production build: `pnpm --filter @pulse/admin build`

Playwright intercepts the API and uses fake identities and mock delivery data.
Install its Chromium binary once with `pnpm exec playwright install chromium`
if it is not already available.

## Security assumptions

- Refresh tokens remain in the API's HttpOnly, SameSite=Strict cookie.
- Access tokens and one-use step-up proofs exist only in memory.
- A non-secret HttpOnly marker lets the Next.js route boundary redirect obvious
  unauthenticated navigation; the API remains the authorization authority.
- Refresh is coordinated so parallel 401 responses cause one refresh request.
- API keys, TOTP secrets and recovery codes are displayed once and never stored
  in browser persistence.
- Push token ciphertext, endpoints, Web Push key material, secret references and
  hashes are excluded or redacted.
- Browser operations use authenticated API endpoints. The Admin Panel never
  mutates PostgreSQL or Redis directly.

Production requires TLS, secure cookies, exact CORS origins, production
cryptographic secrets, a real external secret store, and an independently
reviewed role assignment.

## Production container and readiness

The Admin image is a Next.js standalone production build running as UID 10001.
`GET /api/health/live` checks the Admin process. `GET /api/health/ready` performs
a short server-side request to the internal API readiness endpoint and returns
only `reachable`, `not_ready`, or `unreachable`; it never relays dependency or
secret details. Public API URL values are compiled into the browser bundle, so
the Admin image must be rebuilt for each public staging/production API origin.
