# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/admin/package.json apps/admin/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/deployment/package.json packages/deployment/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/sdk-web/package.json packages/sdk-web/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN chmod 0555 deploy/docker/entrypoint.sh \
 && pnpm --filter @pulse/config build \
 && pnpm --filter @pulse/shared build \
 && pnpm --filter @pulse/api build \
 && pnpm --filter @pulse/api --prod deploy --legacy /release/api

FROM build AS migration
WORKDIR /workspace/packages/database
ENTRYPOINT ["/workspace/deploy/docker/entrypoint.sh"]
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

FROM node:22-alpine AS runtime
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Pulse API" \
      org.opencontainers.image.revision=$VCS_REF \
      org.opencontainers.image.source="self-hosted"
ENV NODE_ENV=production API_PORT=3001
WORKDIR /app
RUN addgroup -S -g 10001 pulse && adduser -S -D -H -u 10001 -G pulse pulse
COPY --from=build --chown=pulse:pulse /release/api/ ./
COPY --from=build --chown=pulse:pulse /workspace/apps/api/dist ./dist
COPY --from=build --chown=pulse:pulse --chmod=0555 /workspace/deploy/docker/entrypoint.sh /usr/local/bin/pulse-entrypoint
USER 10001:10001
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=4 \
  CMD wget -qO- http://127.0.0.1:3001/api/v1/health/live >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/pulse-entrypoint"]
CMD ["node", "dist/src/main.js"]
