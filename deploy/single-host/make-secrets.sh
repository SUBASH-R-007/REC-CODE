#!/usr/bin/env bash
# Write the single-host deployment's secrets, once (docs/DEPLOYMENT.md §5).
#
#   sudo bash deploy/single-host/make-secrets.sh [--bridge-ip 192.168.122.1] [--dir /etc/recx/secrets]
#
# Every value is generated here from the kernel's CSPRNG and written to its
# own file. Nothing is printed, and an EXISTING FILE IS NEVER OVERWRITTEN:
# several of these cannot be rotated by replacing the file —
#   * postgres_password is baked into the data directory at first start;
#   * exam_browser_secret ends every live REC Exam Browser sitting;
#   * totp_encryption_key makes every enrolled authenticator unreadable;
#   * ip_hash_pepper changes every stored address hash.
# To rotate one deliberately, read docs/DEPLOYMENT.md §10 first.
#
# Permissions: the directory is root-only (0700), so no other account on the
# server can reach a secret; each file is 0444 because a compose secret is a
# bind mount that keeps its permissions, and each container reads the ones it
# is given as its own user (postgres 999, node 1000).
set -euo pipefail

DIR=/etc/recx/secrets
BRIDGE_IP=192.168.122.1
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="$2"; shift 2 ;;
    --bridge-ip) BRIDGE_IP="$2"; shift 2 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) printf 'make-secrets.sh: unknown argument %s\n' "$1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" = 0 ] || { echo "make-secrets.sh: run as root" >&2; exit 2; }
command -v openssl >/dev/null || { echo "make-secrets.sh: openssl is not installed" >&2; exit 2; }

umask 077
install -d -m 0700 -o root -g root "$DIR"

hex() { openssl rand -hex "$1"; }
b64url() { openssl rand -base64 "$1" | tr '+/' '-_' | tr -d '=\n'; }

created=()
kept=()
# write NAME VALUE — only if the file does not exist yet.
write() {
  local path="$DIR/$1"
  if [ -e "$path" ]; then kept+=("$1"); return; fi
  printf '%s' "$2" > "$path"
  chmod 0444 "$path"
  created+=("$1")
}
read_secret() { cat "$DIR/$1"; }

write postgres_password "$(hex 32)"
write redis_password "$(hex 32)"
PG="$(read_secret postgres_password)"
RD="$(read_secret redis_password)"

# Inside the compose project (service names), for the containers.
write database_url "postgresql://recx:${PG}@postgres:5432/recx?connection_limit=15"
write database_url_direct "postgresql://recx:${PG}@postgres:5432/recx?connection_limit=5"
write redis_url "redis://:${RD}@redis:6379"
# From the host itself (Postgres is published on loopback only): the backup
# timer, migrations and the bootstrap scripts.
write database_url_host "postgresql://recx:${PG}@127.0.0.1:5432/recx"
# From the judge VM, across the libvirt bridge. Goes into the VM's
# worker.env through cloud-init (deploy/single-host/judge-vm.sh).
write judge_redis_url "redis://:${RD}@${BRIDGE_IP}:6379"

write ip_hash_pepper "$(hex 32)"
write export_signing_secret "$(b64url 48)"
write exam_browser_secret "$(b64url 48)"
write metrics_token "$(hex 32)"
# 32 bytes, base64 — the form lib/env.ts decodes.
write totp_encryption_key "$(openssl rand -base64 32 | tr -d '\n')"

for f in "$DIR"/*; do
  [ -s "$f" ] || { echo "make-secrets.sh: $f is empty" >&2; exit 1; }
done
echo "secrets directory: $DIR (root-only)"
[ ${#created[@]} -eq 0 ] || echo "  created: ${created[*]}"
[ ${#kept[@]} -eq 0 ] || echo "  kept (already present, not overwritten): ${kept[*]}"
echo "No value was printed. Back up this directory somewhere offline: without it, a restored database cannot be reached."
