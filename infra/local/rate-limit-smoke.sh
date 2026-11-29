#!/bin/sh
# Bounded isolated gateway fixture: no real Auth, no accounts, no network access.
set -eu
cd "$(dirname "$0")/../.."
scratch=$(mktemp -d)
name="fixit-rate-limit-test-$(basename "$scratch" | tr -cd '[:alnum:]')"
cleanup() {
  podman rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
mkdir "$scratch/certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -keyout "$scratch/certs/nginx.key" -out "$scratch/certs/nginx.crt" >/dev/null 2>&1
# Preserve the production-shaped gateway limits and routes; replace only DNS/upstreams.
sed -e 's/${NGINX_LOCAL_RESOLVERS}/127.0.0.1/' -e 's/server auth:3001 resolve;/server 127.0.0.1:3001;/' -e 's/server tickets:3002 resolve;/server 127.0.0.1:3001;/' -e 's/server chat:4000 resolve;/server 127.0.0.1:3001;/' infra/local/nginx.conf > "$scratch/default.conf"
printf '\nserver { listen 127.0.0.1:3001; location / { return 200 "fixture"; } location = /api/v1/auth/csrf { default_type application/json; add_header Retry-After 900 always; return 429 "upstream limit"; } }\n' >> "$scratch/default.conf"
podman run -d --name "$name" --network none --cpus=1 --memory=192m --pids-limit=64 --read-only --tmpfs /var/cache/nginx:rw,size=16m --tmpfs /var/run:rw,size=2m --tmpfs /tmp:rw,size=4m -v "$scratch/default.conf:/etc/nginx/conf.d/default.conf:ro,Z" -v "$scratch/certs:/etc/nginx/certs:ro,Z" --entrypoint nginx docker.io/library/nginx:stable-alpine -g 'daemon off;' >/dev/null
podman exec "$name" nginx -t
podman exec "$name" sh -ec '
  base=https://127.0.0.1:8443
  request() { curl -kfsS --max-time 3 "$base$1" >/dev/null; }
  for i in 1 2 3 4 5; do request /health && break; sleep 1; done
  limited=0
  for i in 1 2 3 4 5 6 7 8 9 10; do
    code=$(curl -ksS --max-time 3 -D /tmp/headers -o /tmp/body -w "%{http_code}" -H "X-Forwarded-For: 192.0.2.$i" "$base/api/v1/auth/login")
    case "$code" in
      200) ;;
      429) limited=1; grep -qi "^Retry-After: 2" /tmp/headers; grep -q RATE_LIMITED /tmp/body ;;
      *) exit 1 ;;
    esac
  done
  test "$limited" = 1
  request /health
  request /api/v1/auth/me
  sleep 2
  request /api/v1/auth/login
  code=$(curl -ksS --max-time 3 -D /tmp/headers -o /tmp/body -w "%{http_code}" "$base/api/v1/auth/csrf")
  test "$code" = 429
  grep -qi "^Retry-After: 900" /tmp/headers
  # Exercise the separate API budget against this isolated fixture only.
  set --
  for i in $(seq 1 120); do set -- "$@" -o /dev/null "$base/api/v1/auth/me"; done
  curl -ksS --parallel --parallel-max 12 --max-time 5 -w "%{http_code}\n" "$@" > /tmp/statuses
  grep -qx 429 /tmp/statuses
  request /health
  sleep 3
  request /api/v1/auth/me
  echo "PASS: login/API bursts rejected; forged IP ignored; upstream Retry-After preserved; health available; automatic recovery"
'
