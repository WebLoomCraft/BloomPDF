# syntax=docker/dockerfile:1
# ClearPacket — static app + optional temporary workspace server (zero npm runtime deps).
#
#   docker build -t clearpacket .
#   docker run --rm -p 8080:8080 --read-only --tmpfs /data:size=600m,uid=1000,gid=1000 clearpacket
#
# Mounting /data as tmpfs keeps uploaded (encrypted) files in RAM only; they never touch disk.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && test -f dist/index.html

FROM node:22-alpine AS runtime
LABEL org.opencontainers.image.title="ClearPacket" \
      org.opencontainers.image.description="Client-side PDF editor with an optional 500 MB / 30-minute temporary workspace" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production \
    PORT=8080 \
    CP_DATA_DIR=/data \
    CP_DIST_DIR=/app/dist \
    CP_MAX_BYTES=524288000 \
    CP_IDLE_MS=1800000
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY server ./server
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "server/index.mjs"]
