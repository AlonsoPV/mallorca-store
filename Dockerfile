FROM node:24-bookworm-slim AS build

WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10.26.1 --activate

COPY . .
RUN pnpm install --frozen-lockfile

ARG BASE_PATH=/
ARG VITE_CLERK_PUBLISHABLE_KEY=
ARG VITE_PUBLIC_SITE_URL=
ARG VITE_CLERK_PROXY_URL=/api/__clerk
ENV NODE_ENV=production \
    PORT=19488 \
    BASE_PATH=${BASE_PATH} \
    VITE_CLERK_PUBLISHABLE_KEY=${VITE_CLERK_PUBLISHABLE_KEY} \
    VITE_PUBLIC_SITE_URL=${VITE_PUBLIC_SITE_URL} \
    VITE_CLERK_PROXY_URL=${VITE_CLERK_PROXY_URL}

RUN pnpm --filter @workspace/mallorca-ecommerce run build \
    && pnpm --filter @workspace/api-server run build \
    && pnpm --filter @workspace/api-server deploy --prod --legacy /runtime \
    && mkdir -p /runtime/dist/public \
    && cp -a /workspace/artifacts/mallorca-ecommerce/dist/public/. /runtime/dist/public/

FROM node:24-bookworm-slim AS api

ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build --chown=node:node /runtime/ ./
USER node

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/api/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--enable-source-maps", "dist/index.mjs"]

FROM nginx:stable-alpine AS web

COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/artifacts/mallorca-ecommerce/dist/public/ /usr/share/nginx/html/
EXPOSE 8080
