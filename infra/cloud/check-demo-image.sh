#!/usr/bin/env bash
set -euo pipefail
umask 077
target="${1:?Expected image target}"
image="fixit-$target:local-check"
[[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" == linux/amd64 ]]
scratch="$(mktemp -d)"
name="fixit-image-${scratch##*.}"
network="$name"
app="$name-app"
db="$name-db"
cleanup() {
  docker rm -fv "$app" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

wait_healthy() {
  local status
  for ((i = 0; i < 150; i++)); do
    status="$(docker inspect --format '{{.State.Status}}/{{.State.Health.Status}}' "$app")"
    case "$status" in
      running/healthy) return ;;
      running/*) sleep 1 ;;
      *) break ;;
    esac
  done
  echo "Container did not become healthy: $target ($status)" >&2
  docker logs --tail 30 "$app" >&2 || true
  return 1
}

make_pki() {
  openssl rand -hex 32 >"$scratch/passphrase"
  FIXIT_CA_PASSPHRASE_FILE="$scratch/passphrase" \
    bash infra/cloud/generate-private-service-pki.sh "$scratch/pki"
}

start_postgres() {
  export POSTGRES_PASSWORD
  POSTGRES_PASSWORD="$(openssl rand -hex 24)"
  docker network create --internal "$network" >/dev/null
  docker run -d --name "$db" --network "$network" --tmpfs /var/lib/postgresql/data:rw,size=256m \
    -e POSTGRES_PASSWORD -e POSTGRES_DB=fixit postgres:17.12-alpine >/dev/null
  for ((i = 0; i < 45; i++)); do
    if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then return; fi
    sleep 1
  done
  echo 'Disposable PostgreSQL did not become ready' >&2
  return 1
}

sql() {
  docker exec -i "$db" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d fixit "$@"
}

case "$target" in
  auth)
    node scripts/ci/check-auth-image.mjs
    ;;
  tickets)
    docker run -d --name "$app" --network none --health-interval=2s --health-start-period=0s \
      -e TICKETS_ATTACHMENT_DIRECTORY=/var/lib/fixit/attachments "$image"
    wait_healthy
    ;;
  edge)
    docker run --rm --network none "$image" nginx -t
    docker run -d --name "$app" --network none --health-interval=2s --health-start-period=0s "$image"
    wait_healthy
    docker exec "$app" sh -ec '
      wget -qO /dev/null http://127.0.0.1:8080/
      wget -qO /dev/null http://127.0.0.1:8080/tickets/ci-spa-route
      status=$(wget -S -O /dev/null http://127.0.0.1:8080/internal/v1/session 2>&1 || true)
      echo "$status" | grep -q "HTTP/1.1 404"
    '
    ;;
  migrate|db-admin)
    start_postgres
    export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$db:5432/fixit"
    if [[ "$target" == migrate ]]; then
      docker run --rm --name "$app" --network "$network" -e DATABASE_URL "$image"
      [[ "$(sql -Atc 'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')" == 3 ]]
    else
      docker run --rm --name "$app" --network "$network" -e DATABASE_URL -e DB_ADMIN_ACTION=bootstrap "$image"
      export FIXIT_AUTH_PASSWORD FIXIT_TICKETS_PASSWORD FIXIT_MIGRATION_PASSWORD
      FIXIT_AUTH_PASSWORD="$(openssl rand -hex 24)"
      FIXIT_TICKETS_PASSWORD="$(openssl rand -hex 24)"
      FIXIT_MIGRATION_PASSWORD="$(openssl rand -hex 24)"
      docker run --rm --name "$app" --network "$network" -e DATABASE_URL -e DB_ADMIN_ACTION=set-passwords \
        -e FIXIT_AUTH_PASSWORD -e FIXIT_TICKETS_PASSWORD -e FIXIT_MIGRATION_PASSWORD "$image"
      for migration in docs/database/migrations/*/migration.sql; do sql <"$migration"; done
      docker run --rm --name "$app" --network "$network" -e DATABASE_URL -e DB_ADMIN_ACTION=apply-grants "$image"
      sql -c 'CREATE ROLE fixit_ci_auth NOLOGIN; GRANT fixit_auth_runtime TO fixit_ci_auth'
      sql <scripts/ci/check-auth-privileges.sql
    fi
    ;;
  mongo)
    make_pki
    export MONGO_TLS_CA_PEM MONGO_TLS_CERT_PEM MONGO_TLS_KEY_PEM
    MONGO_TLS_CA_PEM="$(cat "$scratch/pki/ca-cert.pem")"
    MONGO_TLS_CERT_PEM="$(cat "$scratch/pki/mongo-server-cert.pem")"
    MONGO_TLS_KEY_PEM="$(cat "$scratch/pki/mongo-server-key.pem")"
    export MONGO_ROOT_PASSWORD MONGO_CHAT_PASSWORD
    MONGO_ROOT_PASSWORD="$(openssl rand -hex 24)"
    MONGO_CHAT_PASSWORD="$(openssl rand -hex 24)"
    docker run -d --name "$app" --network none --tmpfs /data/db:rw,size=1g \
      --health-interval=3s --health-start-period=60s -e MONGO_ROOT_USERNAME=fixture_root -e MONGO_CHAT_USERNAME=fixture_chat \
      -e MONGO_ROOT_PASSWORD -e MONGO_CHAT_PASSWORD -e MONGO_TLS_CA_PEM -e MONGO_TLS_CERT_PEM -e MONGO_TLS_KEY_PEM "$image"
    wait_healthy
    ;;
  nats)
    make_pki
    export NATS_TLS_CA_PEM NATS_TLS_CERT_PEM NATS_TLS_KEY_PEM NATS_TICKETS_PASSWORD NATS_CHAT_PASSWORD
    NATS_TLS_CA_PEM="$(cat "$scratch/pki/ca-cert.pem")"
    NATS_TLS_CERT_PEM="$(cat "$scratch/pki/nats-server-cert.pem")"
    NATS_TLS_KEY_PEM="$(cat "$scratch/pki/nats-server-key.pem")"
    NATS_TICKETS_PASSWORD="$(openssl rand -hex 24)"
    NATS_CHAT_PASSWORD="$(openssl rand -hex 24)"
    docker run -d --name "$app" --network none --health-interval=3s --health-start-period=45s \
      -e NATS_TLS_CA_PEM -e NATS_TLS_CERT_PEM -e NATS_TLS_KEY_PEM -e NATS_TICKETS_PASSWORD -e NATS_CHAT_PASSWORD "$image"
    wait_healthy
    ;;
  chat)
    make_pki
    cat "$scratch/pki/mongo-server-cert.pem" "$scratch/pki/mongo-server-key.pem" >"$scratch/mongo.pem"
    # The mount is private to this test. The stock image runs mongod as mongodb.
    chmod 0444 "$scratch/mongo.pem" "$scratch/pki/ca-cert.pem"
    docker network create --internal "$network" >/dev/null
    docker run -d --name "$db" --network "$network" --network-alias mongo.fixit.internal --tmpfs /data/db:rw,size=1g \
      --mount "type=bind,src=$scratch/mongo.pem,dst=/tmp/server.pem,readonly" \
      --mount "type=bind,src=$scratch/pki/ca-cert.pem,dst=/tmp/ca.pem,readonly" mongo:8.0.38-noble \
      mongod --bind_ip_all --tlsMode requireTLS --tlsCertificateKeyFile /tmp/server.pem --tlsCAFile /tmp/ca.pem \
      --tlsAllowConnectionsWithoutCertificates
    for ((i = 0; i < 45; i++)); do
      if docker exec "$db" mongosh --quiet --host 127.0.0.1 --tls --tlsCAFile /tmp/ca.pem \
        --eval 'quit(db.runCommand({ping:1}).ok ? 0 : 1)' >/dev/null 2>&1; then break; fi
      if (( i == 44 )); then echo 'TLS MongoDB fixture did not become ready' >&2; exit 1; fi
      sleep 1
    done
    export MONGO_TLS_CA_PEM CHAT_SERVICE_TOKEN
    MONGO_TLS_CA_PEM="$(cat "$scratch/pki/ca-cert.pem")"
    CHAT_SERVICE_TOKEN="$(openssl rand -hex 24)"
    docker run -d --name "$app" --network "$network" --health-interval=2s --health-start-period=0s \
      -e MONGO_URI='mongodb://mongo.fixit.internal:27017/fixit_chat?tls=true' -e MONGO_TLS_CA_PEM \
      -e AUTH_URL=http://auth.invalid -e TICKETS_URL=http://tickets.invalid -e CHAT_SERVICE_TOKEN \
      -e PUBLIC_ORIGIN=https://fixture.invalid "$image"
    wait_healthy
    ;;
  *) echo "Unknown image target: $target" >&2; exit 2 ;;
esac
printf 'PASS: %s image, linux/amd64\n' "$target"
