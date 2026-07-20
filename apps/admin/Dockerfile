# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY apps/admin/package.json apps/admin/package.json
COPY packages/ui/package.json packages/ui/package.json
RUN pnpm install --frozen-lockfile
COPY apps/admin apps/admin
COPY packages/ui packages/ui
ARG NEXT_PUBLIC_API_BASE_URL
ARG NEXT_PUBLIC_APP_NAME="Pulse Bildirim Yönetimi"
ARG NEXT_PUBLIC_ENVIRONMENT=staging
ARG NEXT_OUTPUT=standalone
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL \
    NEXT_PUBLIC_APP_NAME=$NEXT_PUBLIC_APP_NAME \
    NEXT_PUBLIC_ENVIRONMENT=$NEXT_PUBLIC_ENVIRONMENT \
    NEXT_OUTPUT=$NEXT_OUTPUT
RUN pnpm --filter @pulse/ui build && pnpm --filter @pulse/admin build

FROM node:22-alpine AS runtime
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Pulse Admin" \
      org.opencontainers.image.revision=$VCS_REF \
      org.opencontainers.image.source="self-hosted"
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
RUN addgroup -S -g 10001 pulse && adduser -S -D -H -u 10001 -G pulse pulse
COPY --from=build --chown=pulse:pulse /workspace/apps/admin/.next/standalone ./
COPY --from=build --chown=pulse:pulse /workspace/apps/admin/.next/static ./apps/admin/.next/static
COPY --from=build --chown=pulse:pulse /workspace/apps/admin/public ./apps/admin/public
USER 10001:10001
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=4 \
  CMD wget -qO- http://127.0.0.1:3000/api/health/live >/dev/null || exit 1
CMD ["node", "apps/admin/server.js"]
