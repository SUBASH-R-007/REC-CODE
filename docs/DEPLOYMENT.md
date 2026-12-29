# REC Code — Deploying on one server

The whole platform on **one Linux machine with 64 GB of RAM**: the web app,
the database, the queue and the judge. This is the deployment the college
starts with. The multi-host topology in `deploy/compose.{app,db,judge}.yml`
is where it grows to; nothing here closes that door.

Everything this guide runs is in the repository:

| File | What it is |
|---|---|
| `deploy/compose.single-host.yml` | Caddy, eight web replicas, the scheduler, Postgres 17, Redis 7 — one Compose project |
| `deploy/single-host/prepare-host.sh` | one-time server setup (Docker, KVM, backups, firewall forwarding, NTP for the judge) |
| `deploy/single-host/make-secrets.sh` | generates every credential, once, into a root-only directory |
| `deploy/single-host/recx-tools.sh` | migrations, the first super-admins, reference data, judge-node tokens, publishing problems |
| `deploy/single-host/judge-vm.sh` | builds the judge VM from `infra/judge/cloud-init.yaml` |
| `deploy/single-host/single-host.env.example` | the settings file (hostname, image digests, paths) |
| `deploy/single-host/systemd/recx-backup.*` | the nightly backup timer |

Read §2 before buying or allocating anything: the number of CPU cores, not
the RAM, decides how many submissions are judged at once.

---

## 1. What runs where

```
                        ┌─────────────────────── the server (Ubuntu 24.04, 64 GB) ───────────────────────┐
 students ──TLS 443──▶  │  Docker: project recx-prod                                                      │
                        │    caddy ─▶ web ×8 ─┬─▶ postgres 17  (127.0.0.1:5432 only)                       │
                        │                     └─▶ redis 7      (192.168.122.1:6379 only, password)        │
                        │    scheduler ───────┘                                                           │
                        │                                                                                 │
                        │  KVM: recx-judge-1  (its own kernel; the only place student code runs)          │
                        │    judge worker ── HTTPS ─▶ caddy on 192.168.122.1:443  (claim, blobs, result)  │
                        │                 ── Redis ─▶ 192.168.122.1:6379          (queue)                 │
                        │    isolate 2.7 boxes, 11 languages, egress firewall: those two ports + NTP only │
                        └─────────────────────────────────────────────────────────────────────────────────┘
```

**Why the judge is a virtual machine, not a container.** Student code must
never share a kernel, a filesystem or a credential with the database
(`docs/JUDGE.md`). A VM gives the judge its own kernel, which is also what
lets it pass the worker's host-hardening check; on a container — or on WSL —
that check fails, and a production web app quarantines such a node, so
nothing would be judged at all. The VM holds no database password, no
application secret and no student data: one node token and the Redis URL.

---

## 2. Sizing: 64 GB, and 300 submissions at once

### 2.1 Memory

| Who | Limit | Where it is set |
|---|---|---|
| Postgres | 10 GB (`shared_buffers` 2 GB, `effective_cache_size` 6 GB) | `compose.single-host.yml` |
| web ×8 | 1.2 GB each | same (`RECX_WEB_REPLICAS`) |
| Redis | 2 GB | same |
| scheduler | 1 GB | same |
| Caddy | 2 GB | same |
| converter | 1.5 GB | same |
| **Judge VM** | **36 GB** | `judge-vm.sh --memory-gb 36` |

A judge slot is planned at **2 GB + 4 GB for the VM** (`docs/CAPACITY.md`
§2b), so 36 GB carries **up to 16 slots**. That is a ceiling against the worst
case the limits allow (a problem that raises its memory limit to 1 GB while a
checker runs beside it). Ordinary problems use a few MB per slot.

### 2.2 CPU decides the slots

A slot is pinned to one **physical** core. The judge VM keeps two vCPUs for
its own OS and the worker, so **slots = judge vCPUs − 2**. The server keeps
the rest for the web app, Postgres and itself. Four is the least that works;
a web replica renders on one core, so **the cores the judge does not have are
how many students the site can hold** (`docs/CAPACITY.md` §6.4). Put them in
`RECX_WEB_CPUSET`, so a busy site cannot slow a verdict: on the first server
the judge is pinned to 14–31 and the web app has 0–13.

`lscpu` shows the count: *Core(s) per socket × Socket(s)* is the number of
physical cores; ignore the "CPU(s)" line, which counts SMT threads.

### 2.3 What "300 at once" costs

300 submissions arriving in the same moment are always queued and judged —
nothing is lost or mis-judged (`docs/CAPACITY.md` §6.2: 2,000 jobs, zero
internal errors). What the hardware decides is **how long the last student
waits**:

> **time to clear the burst ≈ 300 × seconds per job ÷ slots available to it**

Two figures for *seconds per job*: **1.4 s** was measured on this platform's
problems at saturation (`docs/CAPACITY.md` §6.2 D), and **5 s** is the
deliberately cautious planning figure for big tests and slow languages. A
node serving every queue keeps **2 slots for the Run button**, so a burst of
submissions gets the rest.

| Physical cores | Judge VM vCPUs | Slots | For a submission burst | 300 cleared in (1.4 s/job) | (5 s/job) |
|---|---|---|---|---|---|
| 8 | 5 | 3 | 1 | ~7 min | ~25 min |
| 12 | 8 | 6 | 4 | ~1.8 min | ~6 min |
| **16** | **12** | **10** | **8** | **~53 s** | **~3 min** |
| 20 | 16 | 14 | 12 | ~35 s | ~2 min |
| **24** | **18** | **16** | **14** | **~30 s** | **~1.8 min** |
| 32 | 18 * | 16 * | 14 | ~30 s | ~1.8 min |

\* 16 slots is the 36 GB plan's ceiling; on 32 cores the extra cores are
better left to the host.

**Recommendation: 16 physical cores or more.** With 16, three hundred
students submitting together all have verdicts in under a minute at the
measured speed; with 24, in about half a minute. Below 12 cores the server
still works, but a 300-student moment queues for minutes. And as a ceiling
on the other side: this single server can never run 300 programs *at the
same instant* — that would need 300 slots, about fourteen 32-core judge
hosts — and nothing about a burst requires it.

### 2.4 Graded sittings: a judge of their own

On a node that serves every queue, the graded lanes share with practice and
Run: **ASSESSMENT 60 %** and **CONTEST 50 %** of the slots while the others
have work, and whatever is idle when they do not, less the 2 slots Run always
keeps (`docs/CAPACITY.md` §4). For a 300-student contest on a 16-core server
that is 8 of 10 slots when nothing else is waiting, and 5 when Run is busy too:
about 85 s at the measured speed instead of 53 s.

For a high-stakes sitting, split the judge into two VMs for the day, in
place of `judge-1` (`sudo virsh shutdown recx-judge-1` first, so its cores
are free): one serving **only** the graded queue (a lane that is a node's
only lane is uncapped) and a small one for Run and practice. On a 16-core
server:

```bash
sudo bash deploy/single-host/judge-vm.sh --node-id judge-graded --vcpus 9 --memory-gb 28 \
  --queues judge-assessment --host-cpus 4-12 --ssh-key … --toolchains …
sudo bash deploy/single-host/judge-vm.sh --node-id judge-mixed --vcpus 4 --memory-gb 10 \
  --queues judge-run,judge-practice,judge-rejudge,judge-contest --host-cpus 13-15,3 --ssh-key … --toolchains …
```

(`judge-contest` instead of `judge-assessment` for a contest.) Graded
lanes are also only served by nodes whose calibration, self-check and
hardening pass (`docs/JUDGE.md` §10); `/admin/judge` shows each node's
eligibility. The simplest robust plan is still `docs/CAPACITY.md` §3's:
stagger very large sittings.

---

## 3. Before you start

* **Hardware:** x86-64, VT-x/AMD-V **enabled in the BIOS** (the judge VM
  needs `/dev/kvm`), 64 GB RAM, ≥ 200 GB SSD.
* **OS:** Ubuntu Server 24.04 LTS, fresh install, with a sudo user.
* **Network:** a DNS **A record** for the hostname students will use
  (e.g. `code.rajalakshmi.edu.in`) pointing at the server; inbound **80 and
  443** reachable from the internet (Let's Encrypt validates on 80) — or see
  §11 for a campus-only certificate; outbound HTTPS during setup.
* **Know the network you are on.** This repository was set up behind a
  network that resets TLS to `raw.githubusercontent.com`. Ubuntu's `wsl
  --install` and testlib's installer both need that host; the judge VM does
  not, if you give it the prebuilt toolchain archive from the release bundle
  (§7).

---

## 4. Get the code and the images

On the server, as root, put the code at the commit you are deploying:

```bash
sudo git clone https://github.com/SUBASH-R-007/REC-CODE.git /opt/recx
cd /opt/recx && sudo git checkout <commit>
```

**Images — either load them from the release bundle** (`deploy-bundle/`,
§13):

```bash
sha256sum -c SHA256SUMS
sudo docker load -i recx-web-<commit>.tar
sudo docker load -i recx-tools-<commit>.tar
```

**or build them on the server** from the same commit:

```bash
cd /opt/recx
sudo docker build -t recx-web:<commit> .                   # the application image
sudo docker build --target build -t recx-tools:<commit> .  # migrations and operator scripts
```

The application image is Next's standalone output and does not contain the
Prisma CLI or the operator scripts; the tools image is the same Dockerfile's
`build` stage and does.

---

## 5. Prepare the server, configure, generate secrets

```bash
cd /opt/recx
sudo bash deploy/single-host/prepare-host.sh
```

It installs Docker, KVM/libvirt, the Postgres 17 client and zstd; starts
libvirt's default network (`virbr0`, 192.168.122.1); lets the judge VM's
traffic through Docker's firewall; serves NTP to the VM network; creates
`/etc/recx`, `/srv/recx/{testdata,exam-browser,backups}`; and enables the
nightly backup timer. It is safe to run again.

Edit **`/etc/recx/single-host.env`** (created from the example):

* `RECX_PUBLIC_HOST`, `RECX_APP_URL`, `RECX_ACME_EMAIL` — the hostname;
* `RECX_WEB_IMAGE=recx-web:<commit>` and `RECX_TOOLS_IMAGE=recx-tools:<commit>`
  (both images from the same commit);
* the three public images are already pinned by digest — re-resolve them
  only when upgrading (the command is in the file).

Then the secrets, once:

```bash
sudo bash deploy/single-host/make-secrets.sh
```

Twelve files in `/etc/recx/secrets` (root-only directory). **Nothing is
printed and an existing file is never overwritten** — the Postgres password
is baked into the database at first start, the exam-browser secret signs
every sitting, and the TOTP key encrypts every admin's authenticator.
**Copy `/etc/recx/secrets` somewhere offline now**; a backup without it
cannot be reached.

---

## 6. First start

Everything below is run from `/opt/recx`.

```bash
C="docker compose -f deploy/compose.single-host.yml --env-file /etc/recx/single-host.env"

sudo $C up -d postgres redis                      # 1. the database and the queue
sudo deploy/single-host/recx-tools.sh migrate     # 2. 73 migrations

# 3. the first two super-admins (two-person approval needs two). The
#    password goes in on standard input and must be changed at first sign-in.
read -rs PW && printf '%s\n' "$PW" | sudo deploy/single-host/recx-tools.sh \
  bootstrap-admin RECSUPER01 hod.cse@rajalakshmi.edu.in Firstname Lastname
read -rs PW && printf '%s\n' "$PW" | sudo deploy/single-host/recx-tools.sh \
  bootstrap-admin RECSUPER02 it.admin@rajalakshmi.edu.in Firstname Lastname

sudo deploy/single-host/recx-tools.sh reference-data   # 4. languages, theme, problems, badges, calendar, …
sudo $C up -d                                          # 5. web ×8, scheduler, Caddy
```

**Step 4 is not optional.** A migrated database has no language a student
can submit in: language configurations, the theme, the authored problems,
badges, study plans, the mock-test patterns, a calendar and the inactivity
policy are reference data, written by `seed.ts --production`. It writes **no**
demo account and no judge node.

Check it:

```bash
sudo $C ps                                     # every service Up; web (healthy) ×8
curl -s https://<your-host>/api/health         # "ok":true, db up, redis up, migrations current
```

Sign in at `https://<your-host>/login` as `RECSUPER01`: you are asked for a
new password first. Then `/super/settings/policy` to require a second factor
for admins (recommended; the key is already in place).

---

## 7. The judge VM

**The toolchain archive.** Every judge needs eleven pinned toolchains under
`/opt/toolchains`. The release bundle carries them prebuilt and verified
(`toolchains.tar.xz`, 621 MB, every language compiled and run inside isolate
before it was packed). Without it the VM builds them from source: 30–45
minutes, and it needs `raw.githubusercontent.com`.

```bash
sudo install -d -m 0700 /srv/recx/judge
sudo cp toolchains.tar.xz /srv/recx/judge/          # from the bundle; check SHA256SUMS
sudo ssh-keygen -t ed25519 -f /root/.ssh/recx-judge -N ''   # to log in to the VM if needed
```

Choose the size from §2 and the host CPUs to pin to (`lscpu -e`: list one
CPU per physical core, never two SMT siblings, and leave the first cores to
the host). For a 16-core server with SMT, where CPUs 0–15 are the first
thread of each core:

```bash
sudo bash deploy/single-host/judge-vm.sh \
  --node-id judge-1 --vcpus 12 --memory-gb 40 --host-cpus 4-15 \
  --ssh-key /root/.ssh/recx-judge.pub \
  --toolchains /srv/recx/judge/toolchains.tar.xz
```

It registers the node (the token goes into the VM's user-data and nowhere
else), renders `infra/judge/cloud-init.yaml`, serves the source and the
toolchains to the VM over the bridge only until they are fetched, and boots
it. The VM then provisions itself — isolate, toolchains, the worker, a
verification of every language inside the sandbox, kernel hardening, the
egress firewall — and reboots into the hardened boot path. About 10 minutes.

Then on `/admin/judge`: **judge-1 ONLINE**, self-check *Passed*, host
hardening *Passed*, ASSESSMENT/CONTEST lanes *Eligible*.

**Publish the authored problems** (they arrive as drafts; validation runs
every model solution on the judge you just built):

```bash
for slug in two-sum bracket-cleanup study-pairs handle-maker lab-power-budget second-swipe \
            conveyor-shift playlist-fold bench-blackout session-order exact-change-pair \
            no-neighbour-seating lab-slot-plan; do
  sudo deploy/single-host/recx-tools.sh publish "$slug" --approve
done
```

`--approve` records the operator as the approver; leave it off to have a
second admin approve each in `/admin/problems` (the normal review rule).

`--skip-validation` publishes **without** running the model solutions (no
judge needed): the per-language limits fall back to the declared base limit
× each language's fallback multiplier, and the revision is marked and
audited as published without validation. Content errors, the approval and a
retired problem still block. Use it only when the judge is not up yet; a
validated revision is the one whose limits were measured. The same choice
is in `/admin/problems` ("Approve / Publish without validation").

**Rebuilding the judge** (a kernel update, a quarantined node, a toolchain
change — judge hosts are rebuilt, never repaired):

```bash
sudo virsh destroy recx-judge-1; sudo virsh undefine recx-judge-1 --remove-all-storage
sudo bash deploy/single-host/judge-vm.sh --node-id judge-1 --rotate …same flags…
```

---

## 8. Backups

The timer runs `scripts/ops/backup.sh` at **02:30 every night**: one set
holding the database dump and the test-data store together, verified
straight away with `verify-backup.sh`, kept for 14 days in
`/srv/recx/backups`. **RPO: 24 hours** — take an extra set before every
migration and every contest:

```bash
sudo systemctl start recx-backup.service && journalctl -u recx-backup -n 20
```

**Copy the sets off the server** (another machine, the college NAS, an
encrypted bucket): a backup on the disk it protects is not a backup. And
keep `/etc/recx/secrets` offline beside them.

**Restore drill** (monthly, and before a contest week) — into a scratch
database, never the live one: `scripts/ops/restore.sh` and
`scripts/ops/restore-drill.sh`, `docs/RUNBOOK.md` §2.13.

*Point-in-time recovery* (RPO of minutes) is pgBackRest, as in
`deploy/compose.db.yml` — it needs a Postgres image that contains pgBackRest
for WAL archiving; the stock image does not, which is why this deployment
does not switch archiving on.

---

## 9. Bringing students in

* **Students:** `/admin/students/import` (the LMS roster CSV, every row with
  its `lmsUserId`). Accounts have no password until they choose one through
  "never set one?" on the sign-in page, which needs mail (below), or until
  LMS sign-in is on.
* **LMS sign-in (OIDC):** `docs/RUNBOOK.md` §2.21 — three values from REC
  Learning, as secret files plus environment lines in the compose file.
* **Google sign-in:** `docs/RUNBOOK.md` §2.40. It needs the site to have a
  name and https; Google refuses a bare IP address.
* **Mail:** set `RECX_MAIL_TRANSPORT=smtp`, write the relay URL to
  `/etc/recx/secrets/smtp_url`, uncomment the three `smtp_url` /
  `SMTP_URL_FILE` lines in `deploy/compose.single-host.yml`, and
  `up -d`. Test from `/super/settings/integrations`.
* **Staff roles:** `/super/roles` grants ADMIN, TA_MENTOR or
  PLACEMENT_OFFICER to existing accounts; an ADMIN sees students only through
  an AdminScope grant.
* **Student sections:** every section is visible until a super-admin
  switches some off at `/super/settings/tabs` (Problems, Aptitude,
  Contests, Leaderboard, …); no setting needs writing at deploy time.
  Switching Problems off also hides Contests, Sheets, Learn, Revision and
  Bookmarks. Dashboard, Assessments and Profile cannot be switched off.
  Staff always see everything.
* **Aptitude bank:** `docs/RUNBOOK.md` §2.23 (the CSVs under
  `apps/web/content/aptitude/` through `/admin/aptitude/import`).
* **The academic calendar:** the reference data writes 151 placeholder days
  from today. Replace them with the real term at `/super/calendar` before
  turning the inactivity policy from *report-only* to anything else.

---

## 10. Operating it

**Deploying a new version.** Build or load `recx-web:<new>` and
`recx-tools:<new>`, point the env file at them, then:

```bash
sudo systemctl start recx-backup.service                 # a set first
sudo deploy/single-host/recx-tools.sh migrate            # only if the release adds migrations
sudo $C up -d                                            # replaces web, scheduler
```

Not while a contest or an assessment is live (`/api/health` says
`activeContest` / `activeAssessment`). If the release changes the judge
protocol, rebuild the judge VM after the web app (`docs/RUNBOOK.md` §2.9).

**Changing how many copies of the site run.** Set `RECX_WEB_REPLICAS` and
`RECX_WEB_CPUSET` in `/etc/recx/single-host.env`. Each copy opens up to
`connection_limit` database connections (at the end of the `database_url`
file in `RECX_CREDENTIALS_DIR`), so keep copies × that number under 75; a
server installed before 2026-12-26 still says 15 there and needs 8 for eight
copies. Then `sudo $C up -d`. `sudo $C up -d --force-recreate caddy` after
changing the Caddyfile: it is mounted as a file, and a replaced file is not
seen by a running container.

**Looking at it.** `sudo $C ps`, `sudo $C logs -f web`, `/api/health`;
`/admin/judge` for the fleet; `/super/jobs` for queues and the scheduler;
the VM's own log: `sudo virsh console recx-judge-1` or SSH from the host
(`ssh -i /root/.ssh/recx-judge ubuntu@<vm address>`, `sudo virsh domifaddr
recx-judge-1`), then `journalctl -u recjudge-worker`.

**Secrets.** Never edit one in place without reading its consequence in
`deploy/single-host/make-secrets.sh`; rotating the exam-browser secret ends
live sittings, rotating the TOTP key forces every admin to re-enrol, and the
Postgres password must be changed inside Postgres first.

**After a reboot** everything comes back by itself: Docker after libvirt
(so Redis can bind the bridge address), the VM on autostart, the worker
after its host verification.

---

## 11. A certificate without a public hostname

If the server is reachable only on the campus network, Let's Encrypt cannot
validate it. Either give Caddy a certificate from the college's own CA
(replace the site block's automatic TLS with `tls /path/cert.pem
/path/key.pem` and mount both), or use a DNS-01 challenge with Caddy's DNS
plugin for your provider. The judge VM connects to the same hostname, so its
certificate must be one Node.js trusts: a public CA, or the college CA added
to the VM (`NODE_EXTRA_CA_CERTS` in a drop-in for `recjudge-worker.service`).

---

## 12. REC Exam Browser

A release build accepts only the origins compiled into it. Set yours in
`apps/exam-browser/src/config.ts` (`RELEASE_ORIGINS`), then on a build
machine `pnpm --filter @recx/exam-browser release` produces the installers;
publish them under `/srv/recx/exam-browser` as `deploy/exam-browser/README.md`
describes, and turn downloads on at `/super/settings/integrations` → REC Exam
Browser. Unsigned installers
show a SmartScreen / Gatekeeper warning (`docs/ROADMAP.md` §1.5).

---

## 13. The release bundle

`deploy-bundle/` (not in git) holds what a server without a build toolchain
needs, with a `SHA256SUMS` over all of it:

| File | |
|---|---|
| `recx-web-<commit>.tar` | the application image (`docker load -i`; ~180 MB, layers already compressed) |
| `recx-tools-<commit>.tar` | the tools image (~770 MB) |
| `toolchains.tar.xz` | the judge's eleven toolchains, verified in isolate |
| `recx-<commit>.tar.gz` | the source at that commit (`git archive`) — includes this guide and `deploy/` |
| `IMAGES.txt` | image IDs and the public-image digests the env file pins |

A bundle is for one commit. Rebuild it (both images, the source archive and
`SHA256SUMS`) for every release that changes anything outside `deploy/` and
`docs/`: the tools image is where `migrate` reads the migrations from, so an
older one cannot apply a release's new migrations.

---

## 14. What has been tested, and what has not

Recorded with dates in `docs/RUNBOOK.md` §3. In short:

* **Tested on a development laptop (Docker Desktop, 2026-11-30):** the
  application image built and started for the first time — which found a
  defect that would have kept every web container unhealthy for ever (the
  standalone server bound to the container's hostname, not 127.0.0.1); the
  whole single-host stack healthy behind Caddy with HSTS, CSP and the
  metrics block; migrations, both super-admin bootstraps (and the third
  refused), production reference data with no demo account, sign-in forcing
  a new password; Redis refusing unauthenticated clients; a nightly backup
  set taken and verified.
* **Tested in a nested-KVM VM on the same laptop (five builds, 2026-11-30):**
  `judge-vm.sh` built the judge from `cloud-init.yaml` unattended — archives
  served and fetched whole, bootstrap complete, the VM restarted into the
  hardened boot path, `verify-host.sh` 14/14, the worker's own check
  *host hardening verified*, all 11 languages advertised, sandbox self-check
  12/12, calibration measured. Against the **production** web app (the
  single-host stack above) the node registered **ONLINE**, hardened,
  self-check OK and **eligible for the graded lanes** — the state a laptop
  judge can never reach — and validating a checker-scored draft through it
  judged the C++ and Python models AC and the deliberately wrong one WA, then
  published it. The five builds found five defects, all fixed (RUNBOOK §3),
  two of which would have stopped every real judge: the worker could not read
  a root-only kernel setting on Ubuntu 24.04 and so refused all jobs, and
  `cloud-init.yaml` rewrote its own firewall placeholders when rendered as
  its header instructs.
* **Not tested:** a real server, a real public certificate (the VM trusted
  the test stack's internal CA for the run), a VM larger than 3 vCPUs / 4 GB,
  a real 300-student burst on this topology, and the multi-host files.
