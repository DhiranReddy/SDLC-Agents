# syntax=docker/dockerfile:1
# Frontend image (Next.js standalone server). Build from the repository root (npm workspaces):
#   docker build -f sdlc-ui/Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.example.com -t sdlc-ui .
# NEXT_PUBLIC_* values are inlined into the browser bundle at build time, so set them here, not at runtime.

FROM node:26-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY sdlc-admin/package.json sdlc-admin/
COPY sdlc-ui/package.json sdlc-ui/
RUN npm ci --workspace sdlc-ui --ignore-scripts --no-audit --no-fund
COPY sdlc-ui sdlc-ui
ARG NEXT_PUBLIC_API_URL=http://localhost:8000
ARG NEXT_PUBLIC_DEV_USER=dev@example.com
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_DEV_USER=${NEXT_PUBLIC_DEV_USER}
RUN npm run build --workspace sdlc-ui

FROM node:26-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
# outputFileTracingRoot is the repo root, so the standalone server lives at sdlc-ui/server.js.
COPY --from=build --chown=node:node /app/sdlc-ui/.next/standalone ./
COPY --from=build --chown=node:node /app/sdlc-ui/.next/static ./sdlc-ui/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/login').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "sdlc-ui/server.js"]
