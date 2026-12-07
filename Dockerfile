# syntax=docker/dockerfile:1
# Perfect Suit, hosted mode: many people sign in to one server that uses the
# Claude API on the operator's key. See docs/HOSTING.md before deploying.

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts: nothing in the dependency tree needs them on Linux.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-slim
ENV NODE_ENV=production \
    PERFECT_SUIT_MODE=hosted \
    PERFECT_SUIT_DATA_DIR=/data \
    PERFECT_SUIT_HOST=0.0.0.0 \
    PERFECT_SUIT_PORT=7848 \
    PERFECT_SUIT_NO_OPEN=1
WORKDIR /app
# Code and dependencies are owned by root and read-only to the app user.
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/web ./dist/web
COPY --from=build /app/src/server ./src/server
COPY --from=build /app/src/shared ./src/shared
COPY --from=build /app/assets ./assets
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
VOLUME ["/data"]
EXPOSE 7848
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7848/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server/main.ts"]
