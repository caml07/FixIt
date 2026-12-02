FROM docker.io/library/postgres:17.12-alpine
ADD --chmod=0444 https://truststore.pki.rds.amazonaws.com/us-east-1/us-east-1-bundle.pem /etc/ssl/certs/fixit-rds.pem
COPY ops/postgres/bootstrap-runtime-roles.sql /app/bootstrap-runtime-roles.sql
COPY ops/postgres/set-runtime-passwords.sql /app/set-runtime-passwords.sql
COPY ops/postgres/runtime-roles.sql /app/runtime-roles.sql
COPY infra/cloud/db-admin-entrypoint.sh /usr/local/bin/fixit-db-admin
RUN chmod 0555 /usr/local/bin/fixit-db-admin
USER postgres
ENTRYPOINT ["/usr/local/bin/fixit-db-admin"]
