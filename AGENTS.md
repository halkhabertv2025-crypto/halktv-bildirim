## Project

This repository contains a self-hosted push notification platform designed
primarily for news and media organizations.

## Required reading

Before modifying code, read:

- docs/SYSTEM_ARCHITECTURE.md
- docs/DATABASE.md
- docs/API_SPEC.md
- docs/AUTH.md
- docs/NOTIFICATION_ENGINE.md
- docs/WEB_PUSH.md
- docs/FCM.md
- docs/ADMIN_PANEL.md
- docs/DEPLOYMENT.md
- docs/AI_DEVELOPMENT_GUIDE.md

## Technology constraints

Use:

- TypeScript
- pnpm
- Turborepo
- Next.js
- NestJS with Fastify
- PostgreSQL
- Prisma
- Redis
- BullMQ
- Firebase Admin SDK
- web-push
- Docker Compose

Do not replace these technologies without documenting the reason.

## Security rules

- Never commit credentials.
- Never commit Firebase service account JSON.
- Never hardcode passwords, API keys or VAPID private keys.
- Use environment variables and `.env.example`.
- Validate all external input.
- Apply authorization at controller and service levels.
- Use rate limiting on authentication and notification endpoints.
- Store API keys and refresh tokens as hashes.
- Every notification send action must create an audit record.

## Development rules

- Work in small, reviewable commits.
- Do not implement unrelated features.
- Do not use TypeScript `any`.
- Add tests for critical logic.
- Run lint, type-check and tests before completing a task.
- Update documentation whenever behavior changes.
- Do not claim tests passed unless they were actually executed.

## Notification safety

- Do not send real notifications during development or tests.
- Providers must support a mock mode.
- Bulk sends must require an explicit confirmation state.
- Breaking-news sends must be auditable.
- Use idempotency keys to prevent duplicate sends.

## Completion format

At the end of every task report:

1. Files changed
2. Architecture decisions
3. Tests executed
4. Known limitations
5. Required manual configuration
