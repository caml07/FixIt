FROM docker.io/library/mongo:8.0.38-noble
USER root

COPY infra/cloud/mongo-entrypoint.sh /usr/local/bin/fixit-mongo-entrypoint.sh
COPY infra/cloud/mongo-init/ /docker-entrypoint-initdb.d/
COPY infra/cloud/mongo-healthcheck.js /usr/local/bin/fixit-mongo-healthcheck.js

RUN chmod 0555 /usr/local/bin/fixit-mongo-entrypoint.sh \
    && chmod 0444 /docker-entrypoint-initdb.d/*.js \
    && chmod 0444 /usr/local/bin/fixit-mongo-healthcheck.js

EXPOSE 27017
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["mongosh", "--quiet", "--norc", "--host", "127.0.0.1", "--port", "27017", "--tls", "--tlsCAFile", "/run/fixit-mongo/ca.pem", "--file", "/usr/local/bin/fixit-mongo-healthcheck.js"]

ENTRYPOINT ["/usr/local/bin/fixit-mongo-entrypoint.sh"]
