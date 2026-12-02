#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Creates short-lived private service PKI material for the academic demo.
# This script only writes local files; it never calls AWS or uploads secrets.

readonly MONGO_DNS="mongo.fixit.internal"
readonly NATS_DNS="nats.fixit.internal"
readonly CERT_DAYS="90"

usage() {
  cat <<'USAGE'
Usage: generate-private-service-pki.sh [output-directory]

Creates a new mode-0700 directory (outside the Git worktree) containing:
  ca-cert.pem                 Public trust anchor
  ca-key.pem                  Encrypted CA private key; keep operator-only
  mongo-server-cert.pem       MongoDB leaf certificate
  mongo-server-key.pem        MongoDB private key; deliver as a secret
  nats-server-cert.pem        NATS leaf certificate
  nats-server-key.pem         NATS private key; deliver as a secret
  DELIVERY.txt                Secret-delivery and handling notes

If no directory is supplied, a unique directory is created under ${TMPDIR:-/tmp}.
Set FIXIT_CA_PASSPHRASE_FILE to use an existing passphrase file with mode 0600
or stricter. Otherwise the passphrase is requested twice through the terminal.
The CA passphrase is never written to the output directory.
USAGE
}

fail() {
  printf 'Error: %s\n' "$1" >&2
  exit 1
}

[[ "${1:-}" != "--help" && "${1:-}" != "-h" ]] || { usage; exit 0; }
[[ "$#" -le 1 ]] || { usage >&2; exit 2; }
command -v openssl >/dev/null 2>&1 || fail "OpenSSL is required."
command -v git >/dev/null 2>&1 || fail "Git is required to keep output outside the worktree."
command -v stat >/dev/null 2>&1 || fail "GNU-compatible stat is required to verify private file modes."
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    fail "Run this script in Linux (for example AWS CloudShell); Git Bash cannot guarantee restrictive POSIX private-key permissions."
    ;;
esac

repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" || fail "Run this script from inside the FixIt Git worktree."
repo_root="$(cd -- "$repo_root" && pwd -P)"

if [[ -n "${1:-}" ]]; then
  requested_dir="$1"
  [[ "$requested_dir" = /* ]] || requested_dir="$PWD/$requested_dir"
  [[ ! -e "$requested_dir" && ! -L "$requested_dir" ]] || fail "Output directory already exists; choose a new path."
  mkdir -m 700 -- "$requested_dir" || fail "Could not create output directory."
  output_dir="$(cd -- "$requested_dir" && pwd -P)"
else
  temp_root="${TMPDIR:-/tmp}"
  [[ -d "$temp_root" ]] || fail "Temporary directory does not exist: $temp_root"
  output_dir="$(mktemp -d "$temp_root/fixit-private-pki.XXXXXXXX")" || fail "Could not create a private output directory."
  chmod 700 -- "$output_dir"
  output_dir="$(cd -- "$output_dir" && pwd -P)"
fi
chmod 700 -- "$output_dir"
[[ "$(stat -c '%a' -- "$output_dir")" == "700" ]] || fail "Output directory permissions are not private (expected mode 700)."

case "$output_dir/" in
  "$repo_root/"*)
    rmdir -- "$output_dir" 2>/dev/null || true
    fail "Refusing to create certificate material inside the Git worktree."
    ;;
esac

cleanup_passphrase_file=""
work_dir=""
cleanup_generated_material() {
  local exit_status=$?
  if [[ -n "$cleanup_passphrase_file" ]]; then
    rm -f -- "$cleanup_passphrase_file" 2>/dev/null || true
  fi
  if [[ -n "$work_dir" && -d "$work_dir" ]]; then
    rm -f -- "$work_dir"/* "$work_dir"/.[!.]* "$work_dir"/..?* 2>/dev/null || true
    rmdir -- "$work_dir" 2>/dev/null || true
  fi
  if (( exit_status != 0 )); then
    rm -f -- "$output_dir/ca-cert.pem" "$output_dir/ca-key.pem" \
      "$output_dir/mongo-server-cert.pem" "$output_dir/mongo-server-key.pem" \
      "$output_dir/nats-server-cert.pem" "$output_dir/nats-server-key.pem" \
      "$output_dir/DELIVERY.txt" 2>/dev/null || true
    rmdir -- "$output_dir" 2>/dev/null || true
  fi
  return "$exit_status"
}
trap cleanup_generated_material EXIT

if [[ -n "${FIXIT_CA_PASSPHRASE_FILE:-}" ]]; then
  passphrase_file="$FIXIT_CA_PASSPHRASE_FILE"
  [[ -f "$passphrase_file" && ! -L "$passphrase_file" ]] || fail "FIXIT_CA_PASSPHRASE_FILE must name a regular, non-symlink file."
  mode="$(stat -c '%a' -- "$passphrase_file" 2>/dev/null)" || fail "Cannot inspect passphrase file permissions."
  (( (8#$mode & 077) == 0 )) || fail "Passphrase file must not be accessible by group or others (use chmod 600)."
  [[ -s "$passphrase_file" ]] || fail "Passphrase file is empty."
else
  [[ -r /dev/tty && -w /dev/tty ]] || fail "No terminal is available; provide FIXIT_CA_PASSPHRASE_FILE with mode 0600."
  IFS= read -r -s -p 'Choose CA passphrase (at least 20 characters): ' ca_passphrase </dev/tty
  printf '\n' >/dev/tty
  IFS= read -r -s -p 'Confirm CA passphrase: ' ca_passphrase_confirm </dev/tty
  printf '\n' >/dev/tty
  [[ "$ca_passphrase" == "$ca_passphrase_confirm" ]] || fail "Passphrases do not match."
  (( ${#ca_passphrase} >= 20 )) || fail "CA passphrase must be at least 20 characters."
  passphrase_file="$output_dir/.ca-passphrase.tmp"
  printf '%s\n' "$ca_passphrase" >"$passphrase_file"
  chmod 600 -- "$passphrase_file"
  unset ca_passphrase ca_passphrase_confirm
  cleanup_passphrase_file="$passphrase_file"
fi

openssl_passphrase_source="file:$passphrase_file"

work_dir="$output_dir/.work"
mkdir -m 700 -- "$work_dir"

write_server_config() {
  local hostname="$1" config_path="$2"
  local extra_san="${3:-}"
  local subject_alt_name="DNS:${hostname}"
  if [[ -n "$extra_san" ]]; then
    subject_alt_name+=",${extra_san}"
  fi
  cat >"$config_path" <<EOF
[req]
prompt = no
distinguished_name = subject
req_extensions = server_ext

[subject]
CN = ${hostname}

[server_ext]
subjectAltName = ${subject_alt_name}

[server_cert]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = ${subject_alt_name}
EOF
  chmod 600 -- "$config_path"
}

cat >"$work_dir/ca.cnf" <<'EOF'
[req]
prompt = no
distinguished_name = subject
x509_extensions = ca_cert

[subject]
CN = FixIt Temporary Demo Private CA

[ca_cert]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
EOF
chmod 600 -- "$work_dir/ca.cnf"

issue_server_cert() {
  local hostname="$1"
  local stem="$2"
  local extra_san="${3:-}"
  local config_path="$work_dir/${stem}.cnf"
  write_server_config "$hostname" "$config_path" "$extra_san"
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 \
    -out "$output_dir/${stem}-server-key.pem" >/dev/null 2>&1
  chmod 600 -- "$output_dir/${stem}-server-key.pem"
  [[ "$(stat -c '%a' -- "$output_dir/${stem}-server-key.pem")" == "600" ]] || fail "$stem key permissions are not private (expected mode 600)."
  openssl req -new -key "$output_dir/${stem}-server-key.pem" \
    -config "$config_path" -out "$work_dir/${stem}.csr"
  openssl x509 -req -in "$work_dir/${stem}.csr" \
    -CA "$output_dir/ca-cert.pem" -CAkey "$output_dir/ca-key.pem" \
    -passin "$openssl_passphrase_source" -CAserial "$work_dir/ca-serial" \
    -CAcreateserial -days "$CERT_DAYS" -sha256 -extfile "$config_path" \
    -extensions server_cert -out "$output_dir/${stem}-server-cert.pem"
  chmod 600 -- "$output_dir/${stem}-server-cert.pem"
  [[ "$(stat -c '%a' -- "$output_dir/${stem}-server-cert.pem")" == "600" ]] || fail "$stem certificate permissions are not private (expected mode 600)."
}

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 \
  -quiet -aes-256-cbc -pass "$openssl_passphrase_source" -out "$output_dir/ca-key.pem"
chmod 600 -- "$output_dir/ca-key.pem"
[[ "$(stat -c '%a' -- "$output_dir/ca-key.pem")" == "600" ]] || fail "CA key permissions are not private (expected mode 600)."
openssl req -x509 -new -key "$output_dir/ca-key.pem" \
  -passin "$openssl_passphrase_source" -config "$work_dir/ca.cnf" \
  -extensions ca_cert -sha256 -days "$CERT_DAYS" -out "$output_dir/ca-cert.pem"
chmod 600 -- "$output_dir/ca-cert.pem"
[[ "$(stat -c '%a' -- "$output_dir/ca-cert.pem")" == "600" ]] || fail "CA certificate permissions are not private (expected mode 600)."

issue_server_cert "$MONGO_DNS" mongo "IP:127.0.0.1"
issue_server_cert "$NATS_DNS" nats

openssl verify -CAfile "$output_dir/ca-cert.pem" -purpose sslserver \
  -verify_hostname "$MONGO_DNS" "$output_dir/mongo-server-cert.pem"
openssl verify -CAfile "$output_dir/ca-cert.pem" -purpose sslserver \
  -verify_ip 127.0.0.1 "$output_dir/mongo-server-cert.pem"
openssl verify -CAfile "$output_dir/ca-cert.pem" -purpose sslserver \
  -verify_hostname "$NATS_DNS" "$output_dir/nats-server-cert.pem"

for stem in mongo nats; do
  openssl pkey -in "$output_dir/${stem}-server-key.pem" -pubout \
    -out "$work_dir/${stem}-key.pub.pem" >/dev/null 2>&1
  openssl x509 -in "$output_dir/${stem}-server-cert.pem" -pubkey -noout \
    -out "$work_dir/${stem}-cert.pub.pem"
  cmp -s "$work_dir/${stem}-key.pub.pem" "$work_dir/${stem}-cert.pub.pem" \
    || fail "$stem server certificate does not match its private key."
done

cat >"$output_dir/DELIVERY.txt" <<EOF
FixIt temporary private-service PKI material

DNS SANs: ${MONGO_DNS}, ${NATS_DNS}
MongoDB also has an IP SAN for 127.0.0.1, used only for its TLS-verified
loopback-only first-user initialization listener.
Validity: ${CERT_DAYS} days from generation

Secrets Manager payloads to prepare separately:
  ca-cert.pem                 -> fixit/demo/mongo/ca-certificate
  mongo-server-cert.pem       -> fixit/demo/mongo/server-certificate
  mongo-server-key.pem        -> fixit/demo/mongo/server-private-key
  ca-cert.pem                 -> fixit/demo/nats/ca-certificate
  nats-server-cert.pem        -> fixit/demo/nats/server-certificate
  nats-server-key.pem         -> fixit/demo/nats/server-private-key

Upload each PEM file as the SecretString of its separately scoped secret only
after reviewing the target account, region, secret names, and task IAM scope.
This script does not contact AWS. Never upload ca-key.pem or the CA passphrase
to an application task. Keep the encrypted CA key and its passphrase in
separate approved operator-only custody; losing either requires issuing a new
CA and replacing the dependent certificates. Keep this output directory
outside Git, restrict access, and remove it securely after delivery and backup.
EOF
chmod 600 -- "$output_dir/DELIVERY.txt"

printf 'Certificate generation and verification succeeded.\n'
printf 'Private output directory: %s\n' "$output_dir"
printf 'Generated SAN certificates for %s and %s (%s days).\n' "$MONGO_DNS" "$NATS_DNS" "$CERT_DAYS"
printf 'No AWS calls were made. Keep ca-key.pem and the CA passphrase outside application secrets.\n'
