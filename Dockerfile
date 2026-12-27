# syntax=docker/dockerfile:1
# Twiggy: one image serving the API, the MCP endpoint and the web app.
# Build:  docker build -t twiggy .
# Run:    docker run -p 8787:8787 --env-file .env -e PUBLIC_ORIGIN=https://your.domain twiggy

FROM node:22-slim AS build
WORKDIR /src
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc* ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm --filter @twiggy/web build && pnpm --filter @twiggy/server build
# A self-contained copy of the server with production dependencies only.
RUN pnpm --filter @twiggy/server deploy --prod /out

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    WEB_DIST=/app/web \
    DATASET_DIR=/app/dataset/twiggy_genie_v1 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /src/apps/server/dist ./dist
COPY --from=build --chown=node:node /src/apps/web/dist ./web
COPY --chown=node:node dataset/twiggy_genie_v1 ./dataset/twiggy_genie_v1
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/main.js"]
