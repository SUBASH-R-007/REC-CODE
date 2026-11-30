#!/usr/bin/env bash
# Create a REC Code judge VM on this server from infra/judge/cloud-init.yaml
# (docs/DEPLOYMENT.md §7).
#
#   sudo bash deploy/single-host/judge-vm.sh \
#     --node-id judge-1 --vcpus 14 --memory-gb 36 \
#     --ssh-key /root/.ssh/id_ed25519.pub \
#     --toolchains /srv/recx/judge/toolchains.tar.xz \
#     [--host-cpus 2-15] [--queues all] [--disk-gb 60] [--rotate]
#
# What it does, in order, and what it refuses:
#   1. sizes the node: slots = vCPUs - 2 (two housekeeping vCPUs for the OS
#      and the worker), each slot pinned to its own vCPU; warns below the
#      docs/CAPACITY.md §2b plan (2 GB per slot + 4 GB) and refuses below
#      half of it (1 GB per slot + 2 GB) — §2b's "workable for ordinary
#      problems" column, which a problem that raises its memory limit to the
#      1 GB ceiling can exceed;
#   2. fetches Ubuntu 24.04's cloud image once and checks its SHA256SUMS;
#   3. registers the node (recx-tools.sh judge-node add) and captures the
#      one-time token without printing it (--rotate re-issues one for an
#      existing id, which is how a VM is rebuilt — hosts are cattle), or
#      takes a token issued elsewhere from --token-file (0600, deleted by
#      the operator afterwards);
#   4. renders cloud-init.yaml with every @PLACEHOLDER@ and refuses if any is
#      left, into a root-only file that is deleted afterwards;
#   5. serves the source archive and the toolchain archive to the VM over the
#      bridge address only, and only until both have been fetched;
#   6. boots the VM with virt-install and waits for the bootstrap to fetch
#      what it needs. The VM then provisions itself (~10 min with a
#      toolchain archive, 30-45 without) and reboots into the hardened boot
#      path; the node turns ONLINE on /admin/judge with its first heartbeat.
#
# --host-cpus pins vCPU i to the i-th listed host CPU, so a slot's timing is
# not shared with the database or the web app. List one logical CPU per
# PHYSICAL core (`lscpu -e`: one CPU per CORE value), never both SMT
# siblings, and leave the first cores to the host. Optional but recommended.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
ENV_FILE="${RECX_ENV_FILE:-/etc/recx/single-host.env}"
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  . "$ENV_FILE"
  set +a
fi
SECRETS="${RECX_CREDENTIALS_DIR:-/etc/recx/secrets}"
BRIDGE_IP="${RECX_JUDGE_BRIDGE_IP:-192.168.122.1}"
PUBLIC_HOST="${RECX_PUBLIC_HOST:-}"
WORK=/var/lib/recx/judge
IMAGES=/var/lib/libvirt/images
CLOUD_IMG_URL="https://cloud-images.ubuntu.com/noble/current"
CLOUD_IMG="noble-server-cloudimg-amd64.img"
SERVE_PORT=8088
ALL_QUEUES="judge-assessment,judge-contest,judge-run,judge-practice,judge-rejudge"

NODE_ID="" VCPUS="" MEM_GB="" SSH_KEY="" TOOLCHAINS="" HOST_CPUS="" QUEUES="all" DISK_GB=60 ROTATE=0 SOURCE="" TOKEN_FILE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --node-id) NODE_ID="$2"; shift 2 ;;
    --token-file) TOKEN_FILE="$2"; shift 2 ;;
    --vcpus) VCPUS="$2"; shift 2 ;;
    --memory-gb) MEM_GB="$2"; shift 2 ;;
    --ssh-key) SSH_KEY="$2"; shift 2 ;;
    --toolchains) TOOLCHAINS="$2"; shift 2 ;;
    --source) SOURCE="$2"; shift 2 ;;
    --host-cpus) HOST_CPUS="$2"; shift 2 ;;
    --queues) QUEUES="$2"; shift 2 ;;
    --disk-gb) DISK_GB="$2"; shift 2 ;;
    --public-host) PUBLIC_HOST="$2"; shift 2 ;;
    --rotate) ROTATE=1; shift ;;
    -h|--help) sed -n '2,39p' "$0"; exit 0 ;;
    *) echo "judge-vm.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done
die() { echo "judge-vm.sh: $*" >&2; exit 2; }
step() { echo "[judge-vm] $*"; }

[ "$(id -u)" = 0 ] || die "run as root"
for tool in virsh virt-install qemu-img curl python3 sha256sum git; do command -v "$tool" >/dev/null || die "$tool is not installed (prepare-host.sh)"; done
[[ "$NODE_ID" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die "--node-id: 1-64 letters, digits, '.', '_' or '-'"
[[ "$VCPUS" =~ ^[0-9]+$ ]] && [ "$VCPUS" -ge 3 ] || die "--vcpus: at least 3 (two housekeeping + one slot)"
[[ "$MEM_GB" =~ ^[0-9]+$ ]] || die "--memory-gb is required"
[ -n "$PUBLIC_HOST" ] || die "RECX_PUBLIC_HOST is not set ($ENV_FILE) and no --public-host given"
[ -r "$SSH_KEY" ] || die "--ssh-key: a readable public key file is required"
[ -r "$SECRETS/judge_redis_url" ] || die "$SECRETS/judge_redis_url missing (make-secrets.sh)"

# ── 1. Sizing ──────────────────────────────────────────────────────────────
SLOTS=$((VCPUS - 2))
PLAN_GB=$((SLOTS * 2 + 4))
FLOOR_GB=$((SLOTS + 2))
[ "$MEM_GB" -ge "$FLOOR_GB" ] || die "$SLOTS slots need at least ${FLOOR_GB} GB (and ${PLAN_GB} GB by docs/CAPACITY.md §2b); --memory-gb is $MEM_GB"
[ "$MEM_GB" -ge "$PLAN_GB" ] || step "WARNING: ${MEM_GB} GB is below the ${PLAN_GB} GB plan for $SLOTS slots (2 GB per slot + 4 GB): fine for ordinary problems, not for one that raises its memory limit to the 1 GB ceiling"
[ "$SLOTS" -le 100 ] || die "at most 100 slots per node (RECX_BOX_BASE + RECX_SLOTS <= 100)"
SLOT_CPUS="$(seq -s, 2 $((VCPUS - 1)))"
case "$QUEUES" in all) QUEUES="$ALL_QUEUES" ;; esac
[[ "$QUEUES" =~ ^judge-(assessment|contest|run|practice|rejudge)(,judge-(assessment|contest|run|practice|rejudge))*$ ]] \
  || die "--queues: 'all' or a comma list of judge-assessment,judge-contest,judge-run,judge-practice,judge-rejudge"
step "node $NODE_ID: $VCPUS vCPUs, ${MEM_GB} GB, $SLOTS slots on vCPUs $SLOT_CPUS, queues $QUEUES"

CPUTUNE=()
if [ -n "$HOST_CPUS" ]; then
  mapfile -t host_list < <(echo "$HOST_CPUS" | tr ',' '\n' | while IFS=- read -r a b; do seq "$a" "${b:-$a}"; done)
  [ "${#host_list[@]}" -eq "$VCPUS" ] || die "--host-cpus lists ${#host_list[@]} CPUs for $VCPUS vCPUs"
  pins=""
  for i in "${!host_list[@]}"; do pins+="${pins:+,}vcpupin${i}.vcpu=${i},vcpupin${i}.cpuset=${host_list[$i]}"; done
  CPUTUNE=(--cputune "$pins")
fi

install -d -m 0700 "$WORK" "$WORK/$NODE_ID" "$WORK/serve"
cleanup_files() { rm -f "$WORK/$NODE_ID/user-data.yaml"; }
trap cleanup_files EXIT

# ── 2. Base image ──────────────────────────────────────────────────────────
if [ ! -f "$IMAGES/$CLOUD_IMG" ]; then
  step "fetching $CLOUD_IMG"
  curl -fsSL -o "$IMAGES/$CLOUD_IMG.part" "$CLOUD_IMG_URL/$CLOUD_IMG"
  curl -fsSL -o "$WORK/SHA256SUMS" "$CLOUD_IMG_URL/SHA256SUMS"
  expected="$(grep " \*\?$CLOUD_IMG\$" "$WORK/SHA256SUMS" | cut -d' ' -f1)"
  [ -n "$expected" ] || die "no checksum for $CLOUD_IMG in SHA256SUMS"
  echo "$expected  $IMAGES/$CLOUD_IMG.part" | sha256sum -c - >/dev/null || die "cloud image checksum mismatch"
  mv "$IMAGES/$CLOUD_IMG.part" "$IMAGES/$CLOUD_IMG"
fi
DISK="$IMAGES/recx-$NODE_ID.qcow2"
if virsh dominfo "recx-$NODE_ID" >/dev/null 2>&1; then
  die "a VM named recx-$NODE_ID exists. To rebuild it: virsh destroy recx-$NODE_ID; virsh undefine recx-$NODE_ID --remove-all-storage; then run this again with --rotate"
fi
rm -f "$DISK"
qemu-img create -q -f qcow2 -F qcow2 -b "$IMAGES/$CLOUD_IMG" "$DISK" "${DISK_GB}G"

# ── 3. Archives the VM fetches during bootstrap ────────────────────────────
rm -f "$WORK/serve/"*
if [ -n "$SOURCE" ]; then
  cp "$SOURCE" "$WORK/serve/recx.tar.gz"
else
  git -C "$REPO" archive --format=tar.gz --prefix=recx/ HEAD > "$WORK/serve/recx.tar.gz"
fi
SOURCE_SHA="$(sha256sum "$WORK/serve/recx.tar.gz" | cut -d' ' -f1)"
TC_URL="" TC_SHA=""
if [ -n "$TOOLCHAINS" ]; then
  [ -r "$TOOLCHAINS" ] || die "--toolchains: $TOOLCHAINS not readable"
  ln -f "$TOOLCHAINS" "$WORK/serve/toolchains.tar.xz" 2>/dev/null || cp "$TOOLCHAINS" "$WORK/serve/toolchains.tar.xz"
  TC_URL="http://$BRIDGE_IP:$SERVE_PORT/toolchains.tar.xz"
  TC_SHA="$(sha256sum "$WORK/serve/toolchains.tar.xz" | cut -d' ' -f1)"
else
  step "no --toolchains: the VM builds every toolchain from source (30-45 min, needs raw.githubusercontent.com for testlib)"
fi

# ── 4. Register the node; the token goes into the user-data and nowhere else
if [ -n "$TOKEN_FILE" ]; then
  [ -r "$TOKEN_FILE" ] || die "--token-file: $TOKEN_FILE not readable"
  TOKEN="$(head -1 "$TOKEN_FILE" | tr -d '[:space:]')"
  [[ "$TOKEN" =~ ^[A-Za-z0-9_-]{32,}$ ]] || die "--token-file does not hold a node token"
  step "using the node token in $TOKEN_FILE (node $NODE_ID must already be registered with it)"
else
  step "registering judge node $NODE_ID"
  verb=add; [ "$ROTATE" = 1 ] && verb=rotate
  reg="$("$REPO/deploy/single-host/recx-tools.sh" judge-node "$verb" "$NODE_ID" 2>&1)" || { echo "$reg" >&2; die "registration failed"; }
  TOKEN="$(printf '%s\n' "$reg" | grep -E '^  [A-Za-z0-9_-]{32,}$' | tr -d ' ' | head -1)"
  [ -n "$TOKEN" ] || die "registration succeeded but no token was found in its output"
  printf '%s\n' "$reg" | grep -vE '^  [A-Za-z0-9_-]{32,}$' | sed 's/^/    /'
fi

# ── 5. Render cloud-init ───────────────────────────────────────────────────
UD="$WORK/$NODE_ID/user-data.yaml"
esc() { printf '%s' "$1" | sed -e 's/[|&\\]/\\&/g'; }
( umask 077
  sed -e "s|@ADMIN_SSH_KEY@|$(esc "$(head -1 "$SSH_KEY")")|g" \
      -e "s|@ADMIN_CIDR@|$(esc "$BRIDGE_IP/32")|g" \
      -e "s|@APP_HOST@|$(esc "$BRIDGE_IP")|g" \
      -e "s|@APP_HOSTNAME@|$(esc "$PUBLIC_HOST")|g" \
      -e "s|@REDIS_HOST@|$(esc "$BRIDGE_IP")|g" \
      -e "s|@REDIS_URL@|$(esc "$(cat "$SECRETS/judge_redis_url")")|g" \
      -e "s|@RECX_NODE_ID@|$(esc "$NODE_ID")|g" \
      -e "s|@RECX_NODE_TOKEN@|$(esc "$TOKEN")|g" \
      -e "s|@RECJUDGE_SLOTS@|$SLOTS|g" \
      -e "s|@RECX_SLOT_CPUS@|$SLOT_CPUS|g" \
      -e "s|@RECX_QUEUES@|$QUEUES|g" \
      -e "s|@RECX_SOURCE_URL@|http://$BRIDGE_IP:$SERVE_PORT/recx.tar.gz|g" \
      -e "s|@RECX_SOURCE_SHA256@|$SOURCE_SHA|g" \
      -e "s|@TOOLCHAINS_URL@|$(esc "$TC_URL")|g" \
      -e "s|@TOOLCHAINS_SHA256@|$TC_SHA|g" \
      "$REPO/infra/judge/cloud-init.yaml" > "$UD" )
left="$(grep -v '^\s*#' "$UD" | grep -oE '@[A-Z_]+@' | sort -u | tr '\n' ' ' || true)"
[ -z "$left" ] || die "placeholders left in the rendered user-data: $left"
unset TOKEN reg

# ── 6. Serve, boot, wait for the fetches ───────────────────────────────────
LOG="$WORK/$NODE_ID/serve.log"
python3 -m http.server "$SERVE_PORT" --bind "$BRIDGE_IP" --directory "$WORK/serve" >"$LOG" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true; cleanup_files' EXIT
sleep 1
kill -0 "$SERVER" 2>/dev/null || die "could not serve on $BRIDGE_IP:$SERVE_PORT (is the libvirt network up?): $(cat "$LOG")"

# The libvirt OS database on a fresh Ubuntu 24.04 may not know ubuntu24.04
# yet (it only tunes virtual hardware defaults); fall back to the newest it has.
OS_VARIANT=ubuntu24.04
if command -v osinfo-query >/dev/null && ! osinfo-query os short-id=ubuntu24.04 2>/dev/null | grep -q ubuntu24.04; then
  OS_VARIANT="$(osinfo-query os 2>/dev/null | awk '{print $1}' | grep -E '^ubuntu[0-9]+\.[0-9]+$' | sort -V | tail -1)"
  OS_VARIANT="${OS_VARIANT:-linux2022}"
fi

step "creating VM recx-$NODE_ID (os-variant $OS_VARIANT)"
virt-install --name "recx-$NODE_ID" \
  --memory $((MEM_GB * 1024)) \
  --vcpus "$VCPUS,sockets=1,cores=$VCPUS,threads=1" \
  --cpu host-passthrough \
  "${CPUTUNE[@]}" \
  --os-variant "$OS_VARIANT" \
  --disk "path=$DISK,format=qcow2,bus=virtio" \
  --network network=default,model=virtio \
  --cloud-init "user-data=$UD" \
  --graphics none --noautoconsole --autostart \
  --import >/dev/null
step "VM booted; waiting for it to fetch its archives (up to 60 min)"

want=1; [ -n "$TC_URL" ] && want=2
for _ in $(seq 1 720); do
  got="$(grep -cE '"GET /(recx\.tar\.gz|toolchains\.tar\.xz) HTTP/[0-9.]+" 200' "$LOG" || true)"
  [ "$got" -ge "$want" ] && break
  sleep 5
done
[ "${got:-0}" -ge "$want" ] || die "the VM did not fetch its archives within 60 min — check: virsh console recx-$NODE_ID"
# The server logs a request when its response STARTS, not when the body has
# been sent: stopping here cut the 600 MB toolchain archive short in testing
# ("curl: (18) transfer closed with 151351452 bytes remaining"), and the
# VM's checksum then stopped its bootstrap. So keep serving until nothing
# has had a connection open to the server for 15 seconds.
quiet=0
for _ in $(seq 1 360); do
  if ss -Htn state established "( sport = :$SERVE_PORT )" | grep -q .; then quiet=0; else quiet=$((quiet + 1)); fi
  [ "$quiet" -ge 3 ] && break
  sleep 5
done
[ "$quiet" -ge 3 ] || die "the VM was still downloading after 30 min — check: virsh console recx-$NODE_ID"
kill "$SERVER" 2>/dev/null || true
step "archives fetched; the VM is provisioning itself (bootstrap log: /var/log/recjudge-bootstrap.log in the VM)"

# virt-install runs a --cloud-init first boot as an install phase in which a
# reboot STOPS the domain, and restarts it itself only while attached — it is
# not, with --noautoconsole. So the bootstrap's closing reboot leaves the VM
# shut off, and nothing starts it (found by building one, 2026-11-30). Wait
# for that, then start it into the hardened boot path. A bootstrap that fails
# never reboots (cloud-init's power_state is conditional on it finishing), so
# a VM still running after an hour is one to look at.
for _ in $(seq 1 360); do
  [ "$(virsh domstate "recx-$NODE_ID" 2>/dev/null)" = "shut off" ] && break
  sleep 10
done
[ "$(virsh domstate "recx-$NODE_ID" 2>/dev/null)" = "shut off" ] \
  || die "the bootstrap has not finished after 60 min — check: virsh console recx-$NODE_ID, then /var/log/recjudge-bootstrap.log"
virsh start "recx-$NODE_ID" >/dev/null
step "bootstrap done; VM started into the hardened boot path (autostart is on for later boots)."
step "then /admin/judge shows $NODE_ID ONLINE with its first heartbeat, within a minute."
