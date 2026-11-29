FROM docker.io/library/node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM docker.io/library/node:24-bookworm-slim AS runtime
ENV NODE_ENV=production TICKETS_BIND_HOST=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir -p /var/lib/fixit/attachments && chown node:node /var/lib/fixit/attachments
USER node
EXPOSE 3002
CMD ["node", "dist/server.js"]
