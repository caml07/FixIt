#!/bin/sh
set -eu
case "${DB_ADMIN_ACTION:-}" in
  bootstrap) file=/app/bootstrap-runtime-roles.sql ;;
  set-passwords) file=/app/set-runtime-passwords.sql ;;
  apply-grants) file=/app/runtime-roles.sql ;;
  *) echo "DB_ADMIN_ACTION must be bootstrap, set-passwords, or apply-grants" >&2; exit 2 ;;
esac
: "${DATABASE_URL:?DATABASE_URL secret is required}"
exec timeout -k 10 420 psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f "$file"
