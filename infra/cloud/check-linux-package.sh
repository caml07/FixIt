#!/usr/bin/env bash
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
cd "$root"
[[ "$(node --version)" == v24.22.3 ]] || { echo "Node 24.22.3 required" >&2; exit 1; }

install_auth() {
  npm ci --no-fund
  npm run db:generate
}

case "${FIXIT_CI_PACKAGE:?Select auth, tickets, chat or web}" in
  auth)
    install_auth
    npm run db:validate
    FIXIT_BROWSER_PATH="$(command -v google-chrome)"
    FIXIT_OPENSSL_PATH="$(command -v openssl)"
    export FIXIT_BROWSER_PATH FIXIT_OPENSSL_PATH
    command -v script >/dev/null
    ;;
  tickets)
    install_auth
    export FIXIT_PINNED_AUTH_DIR="$root"
    docker pull postgres:17-alpine
    docker pull nats:2.14.10-alpine
    cd services/tickets
    npm ci --no-fund
    ;;
  chat)
    install_auth
    npm --prefix services/tickets ci --no-fund
    npm --prefix services/tickets run build
    cd services/chat
    npm ci --no-fund
    ;;
  web)
    cd apps/web
    npm ci --no-fund
    FIXIT_CHROMIUM_PATH="$(command -v google-chrome)"
    export FIXIT_CHROMIUM_PATH
    ;;
  *) echo "Unknown application package" >&2; exit 2 ;;
esac

# Continue independent checks after failure and return a failing job if any fail.
failed=0
check() {
  printf '\n::group::%s\n' "$*"
  if ! "$@"; then
    printf 'FAILED: %s\n' "$*" >&2
    failed=1
  fi
  echo '::endgroup::'
}
check npm run lint
check npm run typecheck
check npm test
check npm run build
check npm audit --omit=dev --audit-level=high

case "$FIXIT_CI_PACKAGE" in
  auth)
    check env FIXIT_AUTH_RECOVERY_TEST=1 sh scripts/ci/check-auth.sh
    check env FIXIT_AUTH_TTY_TEST=1 sh scripts/ci/check-auth.sh
    echo 'Legacy Auth-to-Tickets harness remains skipped. The Tickets job tests the current session-bound CSRF integration.'
    ;;
  chat)
    check env FIXIT_AUTH_ROOT="$root" sh scripts/test-real-auth.sh
    check env FIXIT_AUTH_ROOT="$root" FIXIT_TICKETS_ROOT="$root/services/tickets" sh scripts/test-real-auth.sh
    ;;
  web)
    check node integration/pwa-browser.mjs
    ;;
esac
exit "$failed"
