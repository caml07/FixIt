#!/bin/sh
# Disposable integration stack. No shared databases or cloud credentials.
set -eu
cd "$(dirname "$0")/../.."
root=$PWD
profile=${FIXIT_LOCAL_PROFILE:-demo}
case "$profile" in
  demo) prefix=fixit-integration; gateway_port=8443; state="$root/.gate2-work/local-stack/runtime" ;;
  recovery) prefix=fixit-recovery; gateway_port=9443; state="$root/.gate2-work/recovery/runtime" ;;
  verification) prefix=fixit-verification; gateway_port=11443; state="$root/.gate2-work/verification/runtime" ;;
  *) echo 'Unknown local profile' >&2; exit 1 ;;
esac
network="$prefix-net"
origin="https://localhost:$gateway_port"
umask 077
if [ -e "$state" ] || podman network exists "$network"; then
  echo "An integration run already exists. Inspect it before restarting." >&2
  exit 1
fi
for part in postgres mongo nats auth tickets chat nginx; do
  if podman container exists "$prefix-$part"; then
    echo "Container name already in use: $prefix-$part" >&2; exit 1
  fi
done
for part in postgres mongo nats attachments; do
  if podman volume exists "$prefix-$part-data"; then
    echo "Volume already exists: $prefix-$part-data" >&2; exit 1
  fi
done
chat_image=localhost/fixit-integration-chat
if [ "$profile" = verification ]; then
  chat_image=localhost/fixit-verification-chat
fi
if [ "$profile" = verification ] && podman volume exists "$prefix-mongo-config-data"; then
  echo "Volume already exists: $prefix-mongo-config-data" >&2; exit 1
fi
for image in localhost/fixit-integration-auth localhost/fixit-integration-tickets "$chat_image"; do
  podman image exists "$image" || {
    echo "Build $image first." >&2; exit 1;
  }
done
test -f apps/web/dist/index.html
mkdir -p "$state/certs"
cleanup() {
  for part in nginx chat tickets auth nats mongo postgres; do
    podman rm -fv "$prefix-$part" >/dev/null 2>&1 || true
  done
  podman network rm "$network" >/dev/null 2>&1 || true
  # Preserve named volumes on failure for investigation; never remove demo data.
}
trap 'cleanup; echo "Startup failed; diagnostics remain in runtime directory." >&2' EXIT
trap 'exit 1' HUP INT TERM
secret() { openssl rand -hex 32; }
pg_admin=$(secret); pg_auth=$(secret); pg_tickets=$(secret)
mongo_admin=$(secret); mongo_chat=$(secret); nats_token=$(secret)
tickets_token=$(secret); chat_token=$(secret); csrf=$(secret)
certs="$state/certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj '/CN=FixIt local integration CA' -keyout "$certs/ca.key" -out "$certs/ca.crt" >/dev/null 2>&1
for name in nginx nats; do
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$name" -keyout "$certs/$name.key" -out "$certs/$name.csr" >/dev/null 2>&1
  printf 'subjectAltName=DNS:localhost,DNS:%s,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' "$name" > "$certs/$name.ext"
  openssl x509 -req -in "$certs/$name.csr" -CA "$certs/ca.crt" -CAkey "$certs/ca.key" -CAcreateserial -days 7 -extfile "$certs/$name.ext" -out "$certs/$name.crt" >/dev/null 2>&1
done
chmod 644 "$certs/"*.crt
# Separate mount directories keep the CA private key out of every container.
mkdir "$state/nginx-tls" "$state/nats-tls" "$state/tickets-trust" "$state/chat-trust"
cp "$certs/nginx.crt" "$certs/nginx.key" "$state/nginx-tls/"
cp "$certs/nats.crt" "$certs/nats.key" "$state/nats-tls/"
cp "$certs/ca.crt" "$state/tickets-trust/"
cp "$certs/ca.crt" "$state/chat-trust/"
chmod 755 "$state/tickets-trust" "$state/chat-trust"
chmod 644 "$state/tickets-trust/ca.crt" "$state/chat-trust/ca.crt"
printf 'POSTGRES_PASSWORD=%s\n' "$pg_admin" > "$state/postgres.env"
printf 'MONGO_INITDB_ROOT_USERNAME=localadmin\nMONGO_INITDB_ROOT_PASSWORD=%s\nCHAT_DB_PASSWORD=%s\n' "$mongo_admin" "$mongo_chat" > "$state/mongo.env"
cat > "$state/mongo-init.js" <<'JS'
db.getSiblingDB("fixit_chat").createUser({user:"chat",pwd:process.env.CHAT_DB_PASSWORD,roles:[{role:"readWrite",db:"fixit_chat"}]});
JS
chmod 644 "$state/mongo-init.js"
cat infra/local/nats.conf > "$state/nats.conf"
printf '\nauthorization { token: "%s" }\n' "$nats_token" >> "$state/nats.conf"
printf 'AUTH_DATABASE_URL=postgresql://auth_local:%s@postgres:5432/postgres\nAUTH_PUBLIC_ORIGIN=%s\nAUTH_CSRF_KEY=%s\nAUTH_TICKETS_SERVICE_TOKEN=%s\nAUTH_CHAT_SERVICE_TOKEN=%s\nAUTH_PASSWORD_BLOCKLIST_FILE=/run/fixit/blocklist.txt\n' "$pg_auth" "$origin" "$csrf" "$tickets_token" "$chat_token" > "$state/auth.env"
printf 'TICKETS_DATABASE_URL=postgresql://tickets_local:%s@postgres:5432/postgres\nAUTH_INTERNAL_URL=http://auth:3001\nTICKETS_AUTH_SERVICE_TOKEN=%s\nTICKETS_CHAT_SERVICE_TOKEN=%s\nTICKETS_PUBLIC_ORIGIN=%s\nTICKETS_ATTACHMENT_DIRECTORY=/var/lib/fixit/attachments\nTICKETS_NATS_URL=tls://nats:4222\nTICKETS_NATS_TOKEN=%s\nNODE_EXTRA_CA_CERTS=/run/fixit/ca.crt\n' "$pg_tickets" "$tickets_token" "$chat_token" "$origin" "$nats_token" > "$state/tickets.env"
printf 'MONGO_URI=mongodb://chat:%s@mongo:27017/fixit_chat?authSource=fixit_chat\nAUTH_URL=http://auth:3001\nTICKETS_URL=http://tickets:3002\nCHAT_SERVICE_TOKEN=%s\nPUBLIC_ORIGIN=%s\n' "$mongo_chat" "$chat_token" "$origin" > "$state/chat.env"
printf 'CHAT_NATS_URL=tls://nats:4222\nCHAT_NATS_TOKEN=%s\nNODE_EXTRA_CA_CERTS=/run/fixit/ca.crt\n' "$nats_token" >> "$state/chat.env"
# Synthetic blocklist for local testing only; production needs the approved corpus.
printf '%s\n' 'synthetic-blocked-password-for-local-tests' > "$state/blocklist.txt"
chmod 644 "$state/blocklist.txt"
podman network create "$network" >/dev/null
for part in postgres mongo nats attachments; do
  podman volume create --label "fixit.local-profile=$profile" "$prefix-$part-data" >/dev/null
done
if [ "$profile" = verification ]; then
  podman volume create --label "fixit.local-profile=$profile" "$prefix-mongo-config-data" >/dev/null
fi
run() {
  part=$1; shift
  if [ "$profile" = verification ]; then
    case "$part" in
      postgres) cpu=0.75; mem=768m ;;
      mongo) cpu=1; mem=1024m ;;
      auth|tickets|chat) cpu=0.5; mem=512m ;;
      nats) cpu=0.25; mem=256m ;;
      nginx) cpu=0.25; mem=128m ;;
    esac
    set -- --pull=never --cpus "$cpu" --memory "$mem" "$@"
  fi
  podman run -d --name "$prefix-$part" --label fixit.local-integration=true --label "fixit.local-profile=$profile" --network "$network" --network-alias "$part" "$@" >/dev/null
}
run postgres --env-file "$state/postgres.env" -p 127.0.0.1::5432 -v "$prefix-postgres-data:/var/lib/postgresql/data" docker.io/library/postgres:17-alpine
if [ "$profile" = verification ]; then
  run mongo --env-file "$state/mongo.env" -v "$prefix-mongo-data:/data/db" -v "$prefix-mongo-config-data:/data/configdb" -v "$state/mongo-init.js:/docker-entrypoint-initdb.d/01-chat.js:ro,Z" docker.io/library/mongo:8.0
else
  run mongo --env-file "$state/mongo.env" -v "$prefix-mongo-data:/data/db" -v "$state/mongo-init.js:/docker-entrypoint-initdb.d/01-chat.js:ro,Z" docker.io/library/mongo:8.0
fi
run nats -p 127.0.0.1::4222 -v "$prefix-nats-data:/data" -v "$state/nats.conf:/etc/nats/nats-server.conf:ro,Z" -v "$state/nats-tls:/etc/nats/certs:ro,Z" docker.io/library/nats:2.14.10-alpine
wait_for() { label=$1; shift; n=0; until "$@" >/dev/null 2>&1; do n=$((n+1)); if [ "$n" -ge 60 ]; then echo "$label readiness timed out" >&2; return 1; fi; sleep 1; done; }
wait_for PostgreSQL podman exec "$prefix-postgres" pg_isready -h 127.0.0.1 -U postgres
pgport=$(podman port "$prefix-postgres" 5432/tcp | sed 's/.*://')
case "$pgport" in ''|*[!0-9]*) exit 1;; esac
DATABASE_URL="postgresql://postgres:$pg_admin@127.0.0.1:$pgport/postgres" npm run db:migrate
podman exec -i "$prefix-postgres" psql -Xq -v ON_ERROR_STOP=1 -U postgres < ops/postgres/runtime-roles.sql
podman exec -i "$prefix-postgres" psql -Xq -v ON_ERROR_STOP=1 -U postgres <<SQL
CREATE ROLE auth_local LOGIN PASSWORD '$pg_auth';
GRANT fixit_auth_runtime TO auth_local;
CREATE ROLE tickets_local LOGIN PASSWORD '$pg_tickets';
GRANT USAGE ON SCHEMA tickets TO tickets_local;
GRANT SELECT ON tickets.categories, tickets.ticket_attachments, tickets.ticket_timeline, tickets.outbox TO tickets_local;
GRANT UPDATE (is_active) ON tickets.categories TO tickets_local;
GRANT SELECT, INSERT, UPDATE ON tickets.support_tickets TO tickets_local;
GRANT INSERT ON tickets.ticket_attachments, tickets.ticket_timeline, tickets.outbox TO tickets_local;
GRANT UPDATE (attempts, published_at) ON tickets.outbox TO tickets_local;
SQL
FIXIT_LOCAL_PROFILE="$profile" FIXIT_LOCAL_STATE="$state" node infra/local/seed.mjs | podman exec -i "$prefix-postgres" psql -Xq -v ON_ERROR_STOP=1 -U postgres
test -s "$state/accounts.json"
# The init entrypoint temporarily listens on loopback; wait for the final
# network listener and the actual least-privilege Chat credentials.
wait_for MongoDB podman exec "$prefix-mongo" mongosh --host mongo --quiet --eval 'const d=db.getSiblingDB("fixit_chat"); if(!d.auth("chat",process.env.CHAT_DB_PASSWORD).ok) quit(2); quit(d.runCommand({ping:1}).ok ? 0 : 1)'
natsport=$(podman port "$prefix-nats" 4222/tcp | sed 's/.*://')
case "$natsport" in ''|*[!0-9]*) exit 1;; esac
FIXIT_NATS_PORT="$natsport" FIXIT_NATS_TOKEN="$nats_token" NODE_EXTRA_CA_CERTS="$certs/ca.crt" node infra/local/provision-nats.mjs
run auth --env-file "$state/auth.env" -v "$state/blocklist.txt:/run/fixit/blocklist.txt:ro,Z" localhost/fixit-integration-auth
run tickets --env-file "$state/tickets.env" -v "$prefix-attachments-data:/var/lib/fixit/attachments:U" -v "$state/tickets-trust/ca.crt:/run/fixit/ca.crt:ro,Z" localhost/fixit-integration-tickets
run chat --env-file "$state/chat.env" -v "$state/chat-trust/ca.crt:/run/fixit/ca.crt:ro,Z" "$chat_image"
for part in auth tickets chat; do
  case "$part" in auth) port=3001;; tickets) port=3002;; chat) port=4000;; esac
  wait_for "$part" podman exec "$prefix-$part" node -e "fetch('http://127.0.0.1:$port/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
done
# Shared read-only artifacts must not be privately relabelled across profiles.
run nginx -p "127.0.0.1:$gateway_port:8443" -e NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 -e 'NGINX_ENVSUBST_FILTER=^NGINX_LOCAL_RESOLVERS$' -v "$root/infra/local/nginx.conf:/etc/nginx/templates/default.conf.template:ro,z" -v "$state/nginx-tls:/etc/nginx/certs:ro,Z" -v "$root/apps/web/dist:/usr/share/nginx/html:ro,z" docker.io/library/nginx:stable-alpine
wait_for NGINX curl --cacert "$certs/ca.crt" -fsS "$origin/health"
trap - EXIT HUP INT TERM
printf 'PASS: local integration gateway at %s\nSynthetic accounts: %s/accounts.json\n' "$origin" "$state"
