FROM docker.io/library/node:24.22.3-bookworm-slim AS web-build
WORKDIR /web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --no-fund
COPY apps/web/ ./
COPY docs/openapi.json /docs/openapi.json
RUN npm run build

FROM scratch AS web-export
COPY --from=web-build /web/dist/ /

FROM docker.io/library/nginx:1.28.0-alpine AS runtime
COPY infra/cloud/nginx.conf /etc/nginx/conf.d/default.conf
COPY infra/cloud/fixit-proxy.conf /etc/nginx/snippets/fixit-proxy.conf
COPY --from=web-build /web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/health"]
