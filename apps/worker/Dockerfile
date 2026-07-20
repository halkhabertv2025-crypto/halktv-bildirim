# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS build
WORKDIR /workspace
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile
COPY apps/worker apps/worker
COPY packages/shared packages/shared
RUN pnpm --filter @pulse/shared build \
 && pnpm --filter @pulse/worker build \
 && pnpm --filter @pulse/worker --prod deploy --legacy /release/worker

FROM node:22-alpine AS runtime
ARG VCS_REF=unknown
LABEL org.opencontainers.image.title="Pulse Worker" \
      org.opencontainers.image.revision=$VCS_REF \
      org.opencontainers.image.source="self-hosted"
ENV NODE_ENV=production WORKER_HEALTH_PORT=3002
WORKDIR /app
RUN addgroup -S -g 10001 pulse && adduser -S -D -H -u 10001 -G pulse pulse
COPY --from=build --chown=pulse:pulse /release/worker/ ./
COPY --from=build --chown=pulse:pulse /workspace/apps/worker/dist ./dist
COPY --chown=pulse:pulse --chmod=0555 deploy/docker/entrypoint.sh /usr/local/bin/pulse-entrypoint
USER 10001:10001
EXPOSE 3002
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=4 \
  CMD wget -qO- http://127.0.0.1:3002/health/live >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/pulse-entrypoint"]
CMD ["node", "dist/src/main.js"]
