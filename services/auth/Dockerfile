FROM node:24.22.3-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
ADD --chmod=0444 https://truststore.pki.rds.amazonaws.com/us-east-1/us-east-1-bundle.pem /etc/ssl/certs/fixit-rds.pem
RUN chmod a+rx /etc/ssl /etc/ssl/certs && chmod a+r /etc/ssl/openssl.cnf

FROM base AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json prisma.config.ts ./
COPY docs/database/schema.prisma ./docs/database/schema.prisma
COPY services/auth/src ./services/auth/src
RUN npm ci --no-audit --no-fund && npm run db:generate && npm run build && npm prune --omit=dev --no-audit --no-fund

# One-shot migration utility. Never run this as an API startup hook.
FROM base AS migrate
WORKDIR /app
COPY package.json package-lock.json tsconfig.json prisma.config.ts ./
COPY docs/database/schema.prisma ./docs/database/schema.prisma
COPY docs/database/migrations ./docs/database/migrations
RUN npm ci --no-audit --no-fund
CMD ["npm", "run", "db:migrate"]

FROM base AS runtime
ENV NODE_ENV=production AUTH_BIND_HOST=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/services/auth/src/server.js"]
