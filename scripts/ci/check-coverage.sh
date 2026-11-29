#!/bin/sh
# Run coverage with the normal disposable fixtures. Requires npm ci per package.
set -eu
cd "$(dirname "$0")/../.."
root=$PWD
out="$root/.gate2-work/coverage"
umask 077
mkdir -p "$out"
# Never use caller-provided databases or opt-in alternate Auth test paths.
unset MONGO_URI DATABASE_URL FIXIT_TEST_DB_URL FIXIT_TEST_TICKETS_DB_URL FIXIT_AUTH_TTY_TEST FIXIT_AUTH_RECOVERY_TEST FIXIT_AUTH_TICKETS_TEST
export FIXIT_COVERAGE=1
run() {
  module=$1
  directory=$2
  shift 2
  if (cd "$root/$directory" && "$@") >"$out/$module.log" 2>&1; then
    printf '%s\n' "PASS: $module coverage ($out/$module.log)"
    grep -E 'all files|All files|Tests .*passed|ℹ pass |ℹ skipped ' "$out/$module.log" || true
  else
    printf '%s\n' "FAIL: $module; inspect $out/$module.log" >&2
    exit 1
  fi
}
run auth . npm test
run tickets services/tickets npm run coverage
run chat services/chat npm test
run web apps/web npm run coverage
printf '%s\n' "HTML/JSON: apps/web/coverage/ (unit/component coverage; browser E2E is separate)"
