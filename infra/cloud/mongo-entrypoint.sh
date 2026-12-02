#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

fail() {
  printf 'MongoDB entrypoint: %s\n' "$1" >&2
  exit 1
}

[[ "$#" -eq 0 ]] || fail "command overrides are not supported"

for name in MONGO_TLS_CA_PEM MONGO_TLS_CERT_PEM MONGO_TLS_KEY_PEM \
  MONGO_ROOT_USERNAME MONGO_ROOT_PASSWORD \
  MONGO_CHAT_USERNAME MONGO_CHAT_PASSWORD; do
  [[ -n "${!name:-}" ]] || fail "required secret/configuration is missing: $name"
done

[[ "$MONGO_TLS_CA_PEM" == *"-----BEGIN CERTIFICATE-----"* ]] ||
  fail "CA certificate is malformed"
[[ "$MONGO_TLS_CERT_PEM" == *"-----BEGIN CERTIFICATE-----"* ]] ||
  fail "server certificate is malformed"
if [[ "$MONGO_TLS_KEY_PEM" != *"-----BEGIN PRIVATE KEY-----"* &&
  "$MONGO_TLS_KEY_PEM" != *"-----BEGIN RSA PRIVATE KEY-----"* ]]; then
  fail "server private key is malformed"
fi

secret_dir="/run/fixit-mongo"
install -d -o mongodb -g mongodb -m 0700 "$secret_dir"
printf '%s' "$MONGO_TLS_CA_PEM" >"$secret_dir/ca.pem"
{
  printf '%s\n' "$MONGO_TLS_CERT_PEM"
  printf '%s\n' "$MONGO_TLS_KEY_PEM"
} >"$secret_dir/server.pem"
printf '%s' "$MONGO_ROOT_USERNAME" >"$secret_dir/root.username"
printf '%s' "$MONGO_ROOT_PASSWORD" >"$secret_dir/root.password"
printf '%s' "$MONGO_CHAT_USERNAME" >"$secret_dir/chat.username"
printf '%s' "$MONGO_CHAT_PASSWORD" >"$secret_dir/chat.password"
chown -R mongodb:mongodb "$secret_dir"
chmod 0400 "$secret_dir"/*
chmod 0500 "$secret_dir"

# Do not pass server private keys or the application password to mongod.
unset MONGO_TLS_CA_PEM MONGO_TLS_CERT_PEM MONGO_TLS_KEY_PEM \
  MONGO_ROOT_PASSWORD MONGO_CHAT_PASSWORD

db_path="/data/db"
mkdir -p "$db_path"
chown mongodb:mongodb "$db_path"
chmod 0700 "$db_path"

bootstrap_pid_file="/tmp/fixit-mongo-bootstrap.pid"
bootstrap_log_file="/tmp/fixit-mongo-bootstrap.log"
bootstrap_pid=""
stop_bootstrap() {
  local exit_status=$?
  if [[ -n "$bootstrap_pid" ]] && kill -0 "$bootstrap_pid" 2>/dev/null; then
    kill -TERM "$bootstrap_pid" 2>/dev/null || true
    for _ in {1..30}; do
      kill -0 "$bootstrap_pid" 2>/dev/null || break
      sleep 1
    done
    if kill -0 "$bootstrap_pid" 2>/dev/null; then
      kill -KILL "$bootstrap_pid" 2>/dev/null || true
    fi
  fi
  return "$exit_status"
}
trap stop_bootstrap EXIT

start_bootstrap() {
  gosu mongodb mongod \
    --dbpath "$db_path" --bind_ip 127.0.0.1 --port 27017 --auth \
    --tlsMode requireTLS --tlsAllowConnectionsWithoutCertificates \
    --tlsCertificateKeyFile "$secret_dir/server.pem" \
    --tlsCAFile "$secret_dir/ca.pem" \
    --fork --logpath "$bootstrap_log_file" --pidfilepath "$bootstrap_pid_file"
  bootstrap_pid="$(<"$bootstrap_pid_file")"
  [[ "$bootstrap_pid" =~ ^[0-9]+$ ]] || fail "MongoDB bootstrap did not start"
  for _ in {1..30}; do
    if kill -0 "$bootstrap_pid" 2>/dev/null && \
      timeout 3s gosu mongodb mongosh --quiet --norc --host 127.0.0.1 --port 27017 \
        --tls --tlsCAFile "$secret_dir/ca.pem" --eval 'quit(0)' \
        >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  fail "MongoDB TLS bootstrap did not become ready"
}

initialize=false
if [[ ! -e "$db_path/WiredTiger" ]]; then initialize=true; fi
rm -f -- /run/fixit-mongo-ready
start_bootstrap
if "$initialize"; then
  gosu mongodb mongosh --quiet --norc --host 127.0.0.1 --port 27017 \
    --tls --tlsCAFile "$secret_dir/ca.pem" \
    --file /docker-entrypoint-initdb.d/00-create-root-user.js
  gosu mongodb mongosh --quiet --norc --host 127.0.0.1 --port 27017 \
    --tls --tlsCAFile "$secret_dir/ca.pem" \
    --file /docker-entrypoint-initdb.d/10-create-chat-user.js
fi
gosu mongodb mongosh --quiet --norc --host 127.0.0.1 --port 27017 \
  --tls --tlsCAFile "$secret_dir/ca.pem" \
  --file /docker-entrypoint-initdb.d/90-verify-users.js

kill -TERM "$bootstrap_pid"
for _ in {1..30}; do
  kill -0 "$bootstrap_pid" 2>/dev/null || break
  sleep 1
done
if kill -0 "$bootstrap_pid" 2>/dev/null; then
  fail "MongoDB bootstrap did not stop cleanly"
fi
bootstrap_pid=""
rm -f -- "$bootstrap_pid_file" "$bootstrap_log_file"
trap - EXIT
touch /run/fixit-mongo-ready

exec gosu mongodb mongod \
  --dbpath "$db_path" --bind_ip_all --port 27017 --auth \
  --tlsMode requireTLS --tlsAllowConnectionsWithoutCertificates \
  --tlsCertificateKeyFile "$secret_dir/server.pem" \
  --tlsCAFile "$secret_dir/ca.pem"
