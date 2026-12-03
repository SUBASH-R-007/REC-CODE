#!/usr/bin/env bash
# One-off operations against the single-host database, run from the TOOLS
# image (docs/DEPLOYMENT.md §6).
#
#   sudo deploy/single-host/recx-tools.sh migrate
#   printf '%s\n' "$PW" | sudo deploy/single-host/recx-tools.sh bootstrap-admin <collegeId> <email> <first> <last>
#   sudo deploy/single-host/recx-tools.sh reference-data
#   sudo deploy/single-host/recx-tools.sh judge-node add <id>
#   sudo deploy/single-host/recx-tools.sh judge-node rotate <id>
#   sudo deploy/single-host/recx-tools.sh publish <slug> [--approve] [--skip-validation]
#   sudo deploy/single-host/recx-tools.sh shell
#
# Why a second image: the application image is Next's traced standalone
# output, which does not contain the Prisma CLI, tsx or the operator scripts
# — `npx prisma` inside it would try to fetch the CLI from npm at deploy
# time. The tools image is the Dockerfile's own `build` stage (the full
# workspace, built from the same commit), tagged recx-tools:<commit>:
#
#   docker build --target build -t recx-tools:<commit> .
#
# It reaches Postgres on the host's loopback (--network host), with the URL
# read from the secrets directory inside the container, so no password is on
# a command line. It runs as root inside the container, never as a service.
set -euo pipefail

ENV_FILE="${RECX_ENV_FILE:-/etc/recx/single-host.env}"
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi
SECRETS="${RECX_CREDENTIALS_DIR:-/etc/recx/secrets}"
TESTDATA="${RECX_TESTDATA_DIR:-/srv/recx/testdata}"
IMAGE="${RECX_TOOLS_IMAGE:?set RECX_TOOLS_IMAGE (recx-tools:<commit>) in $ENV_FILE}"
[ -r "$SECRETS/database_url_host" ] || { echo "recx-tools.sh: $SECRETS/database_url_host not readable (run as root; run make-secrets.sh first)" >&2; exit 2; }

# The environment every command gets, all from files: the host-loopback
# database URL (both names Prisma reads), the pepper lib/env.ts requires,
# Redis as the judge VM sees it (the bridge address — reachable from the host
# too; validation enqueues judge jobs), and the same local test-data store
# the web containers mount.
PRELUDE='set -e
export DATABASE_URL="$(cat /run/recx-secrets/database_url_host)"
export DATABASE_URL_DIRECT="$DATABASE_URL"
export REDIS_URL="$(cat /run/recx-secrets/judge_redis_url)"
export IP_HASH_PEPPER_FILE=/run/recx-secrets/ip_hash_pepper
export TESTDATA_DRIVER=local TESTDATA_DIR=/srv/testdata
cd /src'
# Whatever a command wrote into the store belongs to the web containers'
# `node` user (1000), which reads it and writes new bundles beside it.
EPILOGUE='chown -R 1000:1000 /srv/testdata'

run() {
  docker run --rm -i --network host \
    -v "$SECRETS:/run/recx-secrets:ro" \
    -v "$TESTDATA:/srv/testdata" \
    "$IMAGE" sh -c "$PRELUDE
$1
$EPILOGUE" sh "${@:2}"
}

cmd="${1:-}"
shift || true
case "$cmd" in
  migrate)
    # Expand/contract (docs/RUNBOOK.md §2.13): take a backup first.
    run 'cd packages/db && /src/node_modules/.bin/prisma migrate deploy'
    ;;
  bootstrap-admin)
    [ $# -eq 4 ] || { echo "usage: printf '%s\\n' \"\$PW\" | $0 bootstrap-admin <collegeId> <email> <firstName> <lastName>" >&2; exit 2; }
    [ ! -t 0 ] || { echo "recx-tools.sh: pipe the initial password in on standard input" >&2; exit 2; }
    run 'cd apps/web && /src/node_modules/.bin/tsx --conditions=react-server scripts/bootstrap-super-admin.ts "$@"' "$@"
    ;;
  reference-data)
    # Languages, theme, the authored problems, tags, badges, study plans,
    # mock patterns, calendar, inactivity policy — never a demo account.
    run 'cd apps/web && /src/node_modules/.bin/tsx --conditions=react-server scripts/seed.ts --production' </dev/null
    ;;
  publish)
    [ $# -ge 1 ] || { echo "usage: $0 publish <slug> [--approve] [--skip-validation] [--timeout-min=N]" >&2; exit 2; }
    # Needs the judge VM ONLINE: validation runs every model solution there
    # (not with --skip-validation, which publishes on fallback limits).
    run 'cd apps/web && /src/node_modules/.bin/tsx --conditions=react-server scripts/validate-and-publish.ts "$@"' "$@" </dev/null
    ;;
  judge-node)
    [ $# -eq 2 ] && { [ "$1" = add ] || [ "$1" = rotate ]; } || { echo "usage: $0 judge-node add|rotate <id>" >&2; exit 2; }
    if [ "$1" = add ]; then
      run 'cd apps/web && /src/node_modules/.bin/tsx --conditions=react-server scripts/judge-node.ts add "$1" "$1"' "$2" </dev/null
    else
      run 'cd apps/web && /src/node_modules/.bin/tsx --conditions=react-server scripts/judge-node.ts rotate "$1"' "$2" </dev/null
    fi
    ;;
  shell)
    docker run --rm -it --network host -v "$SECRETS:/run/recx-secrets:ro" -v "$TESTDATA:/srv/testdata" "$IMAGE" sh -c "$PRELUDE
sh; $EPILOGUE"
    ;;
  *)
    sed -n '2,11p' "$0" >&2
    exit 2
    ;;
esac
