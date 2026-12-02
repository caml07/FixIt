FROM docker.io/library/nats:2.14.10-alpine AS broker
FROM docker.io/library/node:24.22.3-bookworm-slim
WORKDIR /app
COPY services/chat/package.json services/chat/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund && npm cache clean --force \
    && install -d -o node -g node -m 0700 /run/fixit-nats /data/jetstream
COPY --from=broker /usr/local/bin/nats-server /usr/local/bin/nats-server
COPY infra/cloud/nats.conf infra/cloud/nats-start.mjs infra/cloud/nats-health.mjs ./
USER node
EXPOSE 4222
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 CMD ["node", "/app/nats-health.mjs"]
CMD ["node", "/app/nats-start.mjs"]
