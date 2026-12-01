# syntax=docker/dockerfile:1
# Backend API image. Build from the repository root (npm workspaces):
#   docker build -f sdlc-admin/Dockerfile -t sdlc-admin .
# Secrets: mount config/config.yaml at /app/config/config.yaml (read-only) and/or pass environment variables.
# Fix runs use the Docker sandbox driver, which needs a Docker daemon: mount /var/run/docker.sock (grants root-equivalent
# access to the host) or set DOCKER_HOST, or use SANDBOX_DRIVER=fly. Nothing is mounted by default.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY sdlc-admin/package.json sdlc-admin/
COPY sdlc-ui/package.json sdlc-ui/
# The root workspace provides TypeScript; install scripts are not needed to compile.
RUN npm ci --workspace sdlc-admin --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY sdlc-admin/tsconfig.json sdlc-admin/
COPY sdlc-admin/src sdlc-admin/src
RUN npm run build --workspace sdlc-admin

FROM node:22-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY sdlc-admin/package.json sdlc-admin/
COPY sdlc-ui/package.json sdlc-ui/
RUN npm ci --workspace sdlc-admin --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    API_HOST=0.0.0.0 \
    API_PORT=8000
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/package.json ./package.json
COPY sdlc-admin/package.json sdlc-admin/
COPY --from=build /app/sdlc-admin/dist sdlc-admin/dist
# Applied on startup; resolved as dist/../migrations.
COPY sdlc-admin/migrations sdlc-admin/migrations
# config.ts looks for <repo root>/config/config.yaml, i.e. /app/config/config.yaml here.
RUN mkdir -p /app/config /app/sdlc-admin/data/attachments && chown -R node:node /app/config /app/sdlc-admin/data
USER node
WORKDIR /app/sdlc-admin
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 8000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "dist/main.js"]
