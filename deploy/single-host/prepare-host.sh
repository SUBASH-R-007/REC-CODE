#!/usr/bin/env bash
# Prepare ONE Ubuntu 24.04 server to run all of REC Code (docs/DEPLOYMENT.md §3).
#
#   sudo bash deploy/single-host/prepare-host.sh
#
# Idempotent: safe to run again. It installs and configures, and starts
# nothing of REC Code's own — that is `docker compose up` and judge-vm.sh.
#
#   * Docker Engine + the compose plugin (Docker's apt repository);
#   * KVM, libvirt and virt-install, for the judge VM;
#   * the PostgreSQL 17 client and zstd, for scripts/ops/backup.sh;
#   * chrony serving time to the judge VM's network (the VM has no other
#     NTP egress — infra/judge/nftables.conf);
#   * forwarding for the libvirt NAT network past Docker's FORWARD policy,
#     which otherwise drops the judge VM's first-boot downloads;
#   * Docker started after libvirt, so Redis can bind the bridge address;
#   * the data directories and the nightly backup timer.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
BRIDGE_NET="${RECX_JUDGE_BRIDGE_NET:-192.168.122.0/24}"
step() { echo "[prepare-host] $*"; }

[ "$(id -u)" = 0 ] || { echo "prepare-host.sh: run as root" >&2; exit 2; }
. /etc/os-release
[ "${VERSION_ID:-}" = "24.04" ] || step "WARNING: written for Ubuntu 24.04, this is ${PRETTY_NAME:-unknown}"
[ -e /dev/kvm ] || { echo "prepare-host.sh: /dev/kvm is missing — enable virtualization (VT-x/AMD-V) in the BIOS; the judge VM needs it" >&2; exit 2; }

step "base packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg chrony zstd python3 openssl git \
  qemu-system-x86 qemu-utils libvirt-daemon-system libvirt-clients virtinst >/dev/null

step "Docker Engine (Docker's apt repository)"
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
fi

step "PostgreSQL 17 client (PGDG), for backups"
if ! command -v /usr/lib/postgresql/17/bin/pg_dump >/dev/null 2>&1; then
  install -d /usr/share/postgresql-common/pgdg
  curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" \
    > /etc/apt/sources.list.d/pgdg.list
  apt-get update -qq
  apt-get install -y -qq postgresql-client-17 >/dev/null
fi

step "libvirt: the default NAT network, started now and at boot"
systemctl enable --now libvirtd >/dev/null
virsh net-info default >/dev/null 2>&1 || virsh net-define /usr/share/libvirt/networks/default.xml >/dev/null
virsh net-autostart default >/dev/null
virsh net-start default >/dev/null 2>&1 || true

step "Docker after libvirt (Redis binds the bridge address)"
install -d /etc/systemd/system/docker.service.d
cat > /etc/systemd/system/docker.service.d/10-recx-after-libvirt.conf <<'UNIT'
[Unit]
After=libvirtd.service network-online.target
Wants=libvirtd.service network-online.target
UNIT

step "forwarding for the judge VM past Docker's FORWARD policy"
cat > /usr/local/sbin/recx-virbr0-forward.sh <<'SH'
#!/bin/sh
# Docker sets the FORWARD policy to DROP; libvirt's NAT for the judge VM is
# forwarded traffic. Allow the bridge both ways, idempotently.
set -e
iptables -N DOCKER-USER 2>/dev/null || true
iptables -C DOCKER-USER -i virbr0 -j ACCEPT 2>/dev/null || iptables -I DOCKER-USER -i virbr0 -j ACCEPT
iptables -C DOCKER-USER -o virbr0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null \
  || iptables -I DOCKER-USER -o virbr0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
SH
chmod 0755 /usr/local/sbin/recx-virbr0-forward.sh
cat > /etc/systemd/system/recx-virbr0-forward.service <<'UNIT'
[Unit]
Description=Let the REC Code judge VM's NAT through Docker's FORWARD policy
After=docker.service libvirtd.service
Requires=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/recx-virbr0-forward.sh

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now docker >/dev/null
systemctl enable --now recx-virbr0-forward.service >/dev/null

step "chrony: serve time to the judge VM network ($BRIDGE_NET)"
install -d /etc/chrony/conf.d
echo "allow $BRIDGE_NET" > /etc/chrony/conf.d/recx-judge.conf
systemctl restart chrony

# Campus time for the host too: journal lines, file times and the 02:30
# backup timer all read in IST. Containers set TZ themselves (compose);
# Postgres stays UTC.
step "time zone: Asia/Kolkata"
timedatectl set-timezone Asia/Kolkata

step "directories"
install -d -m 0700 /etc/recx
install -d -m 0755 /srv/recx
# The test-data store is written by the web containers' `node` user (1000).
install -d -m 0750 -o 1000 -g 1000 /srv/recx/testdata
# Course material (December 2026): written by the web containers and the
# converter, both as `node` (1000).
install -d -m 0750 -o 1000 -g 1000 /srv/recx/course-files
install -d -m 0755 /srv/recx/exam-browser
install -d -m 0700 /srv/recx/backups
install -d -m 0700 /var/lib/recx
[ -f /etc/recx/single-host.env ] || install -m 0600 "$REPO/deploy/single-host/single-host.env.example" /etc/recx/single-host.env

step "nightly backup timer (scripts/ops/backup.sh)"
sed "s|@REPO@|$REPO|g" "$REPO/deploy/single-host/systemd/recx-backup.service" > /etc/systemd/system/recx-backup.service
install -m 0644 "$REPO/deploy/single-host/systemd/recx-backup.timer" /etc/systemd/system/recx-backup.timer
systemctl daemon-reload
# --now: `enable` alone waits for the next boot to start it.
systemctl enable --now recx-backup.timer >/dev/null

step "done. Next: edit /etc/recx/single-host.env, then make-secrets.sh (docs/DEPLOYMENT.md §4–§5)."
