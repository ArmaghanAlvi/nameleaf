# Server and deploy tooling

Scripts that set up the Oracle server, build and ship images, deploy and
roll back, back up schema `live`, and check a deployed site. The site has run
on them since 2026-12-30.
**The user runs all of them.** Claude Code never runs anything here against a
server (CLAUDE.md Safety rule 2).

**Everyday use goes through `make`** (`make help`; settings in `local.mk`,
from `local.mk.example`): `make deploy` runs `images.sh build`, `images.sh ship`
and `deploy.sh deploy` with the checks around them, and `make pins` and
`make admin` send pinned meanings through `server/pins.sh`. This file is the reference
for the scripts, and for setting up a new server.

- Every remote-facing script takes an **SSH alias** as a required argument.
  A plain alias is all it accepts: no hostname, IP or `user@`. Nothing in this
  repo names the server; the alias lives in `~/.ssh/config` on the Mac.
- Smoke and load scripts take a **base URL** as a required argument and run
  from the Mac.
- Every SSH call uses `BatchMode=yes`, so load the key first, once per
  session: `ssh-add --apple-use-keychain ~/.ssh/nameleaf_prod_ed25519`. That
  also stores its passphrase in the macOS keychain. The make targets that use
  SSH do this themselves.

## SSH aliases

Two aliases for the same server, in `~/.ssh/config` (placeholders here):

```
Host nameleaf-prod-admin
    HostName <server-ip>
    User ubuntu
    IdentityFile ~/.ssh/nameleaf_prod_ed25519
    IdentitiesOnly yes

Host nameleaf-prod
    HostName <server-ip>
    User nameleaf
    IdentityFile ~/.ssh/nameleaf_prod_ed25519
    IdentitiesOnly yes
```

| Alias | User | Used for |
|---|---|---|
| `nameleaf-prod-admin` | `ubuntu` (has sudo) | `server/setup.sh`, and anything else that needs sudo |
| `nameleaf-prod` | `nameleaf` (docker group, no sudo) | `images.sh`, `deploy.sh`, `smoke.py`, `load_probe.py`, `vector_parity.sh`, and the server-side scripts deploy puts in `/srv/nameleaf/repo` |

Order on a new server:
1. Create `nameleaf-prod-admin` only.
2. Run `setup.sh` through it (below).
3. In a second terminal, log in as `nameleaf`:
   `ssh -o User=nameleaf nameleaf-prod-admin`.
4. Only then add `nameleaf-prod` (User `nameleaf`).

## Scripts

| Script | Runs on | Purpose | Arguments |
|---|---|---|---|
| `server/setup.sh` | server, as root | Hardening and setup (6c): preflight against E-0.6, data volume, firewall, Docker, user, SSH, dirs, backup and warm-cache cron | `preflight` or `apply`; `[--data-device DEV] [--data-size-gb N]`; `apply --format-data-device DEV` to format the data volume |
| `images.sh` | Mac | Build `linux/arm64` images tagged with the git short SHA (12 chars), with the server's SITE_URL; ship over SSH, sending only the parts the server lacks (6a, 6d) | `build --site-url URL`; `ship --alias A [--tag T] [--replace-tag]` |
| `deploy.sh` | Mac | Deploy HEAD, or roll back (6e) | `bootstrap A`; `deploy A --base-url URL [--site-url URL] [--insecure]`; `rollback A --base-url URL`; `status A` |
| `smoke.py` | Mac | Smoke suite (7a); deploy.sh runs it after every deploy | `--base-url URL [--alias A] [--site-url URL] [--insecure]` |
| `load_probe.py` | Mac | 10 concurrent searches + rate-limit probe, sampling memory and swap (7b) | `--base-url URL --alias A [--concurrency N] [--skip-rate-probe]` |
| `vector_parity.sh` | Mac (+ server via alias) | Embed the B-1.7 texts inside an image (`--network none`) and compare; report only | `encode --image I --out F [--alias A]`; `compare --image I A.json B.json` |
| `server/release.sh` | server | deploy.sh's server half: preflight, bootstrap, activate, rollback, prune, status | called by deploy.sh |
| `server/compose.sh` | server | `nameleaf-compose`: the only way to run compose on the server | compose arguments |
| `server/backup_live.sh` | server, cron | Nightly `pg_dump -n live` + `rclone copy` (6f) | `--keep-local-days N --keep-remote-days N` |
| `server/warm_cache.sh` | server, cron | Keep the search index in memory: 45 s after a reboot, then every 10 minutes. Read-only | `[--max-mb N] [--verbose]` |
| `server/restore_live_test.sh` | server | Restore a live dump into a scratch database | `--dump F --scratch-db restoretest_<x>` |
| `server/restore_live.sh` | server | Replace the meaning counts in the current database with a live dump, saving the old ones first | `--dump F --confirm-db NAME` |
| `server/pins.sh` | server | List the pinned meanings in the current database, or make them equal a list, in one transaction | `list`; `apply --count N` (list on stdin) |
| `compose.server.yml` | server | Compose override that removes `build:` | used by `nameleaf-compose` |

Each script's header has the details, refusals and exit codes.

## Server layout

| Path | What |
|---|---|
| `/mnt/data` | 150 GB data volume (ext4, fstab by UUID, `nofail`) |
| `/mnt/data/docker` | Docker `data-root`: volumes (every published database), container state |
| `/mnt/data/containerd` | containerd's root: images and container snapshots (Engine 29's default image store; Findings E-1) |
| `/mnt/data/backups/live/` | nightly `live` dumps; `backup.log` beside it |
| `/mnt/data/backups/ship.*` | an image upload in progress; always removed, or a day later if the connection was lost |
| `/srv/nameleaf/releases/<sha12>` | one `git archive` per deployed commit |
| `/srv/nameleaf/repo` | symlink to the current release (backend/scripts for the publish gate, C-6.7) |
| `/srv/nameleaf/env/.env.production` | secrets, written by hand from `.env.production.example` (dir mode 700) |
| `/srv/nameleaf/state/` | `image.env` (IMAGE_TAG), `deployed` (tag stack), `history.log`, `deploy.lock`, `warm_cache.log` |
| `/srv/nameleaf/publish/<stamp>` | publish build files (runbook) |
| `/srv/nameleaf/publish.lock` | flock shared by the backup and publish steps |
| `/usr/local/bin/nameleaf-compose` | link to `/srv/nameleaf/repo/deploy/server/compose.sh` |

**Compose on the server is always `nameleaf-compose …`.** It adds
`-f deploy/compose.server.yml`, the env file, and `state/image.env` (which
wins over any IMAGE_TAG in the env file). It refuses `--build` and `down -v`.
IMAGE_TAG is written only by `release.sh`; never edit it by hand.

**Publish steps take the publish lock**, so the nightly backup skips instead
of dumping mid-restore: e.g.
`flock /srv/nameleaf/publish.lock ./restore_reference.sh …` (runbook step 5).

## Setting up a new server

Replace `<site>` with the site's domain and `<sha12>` with the image tag.

1. Create the instance and attach a 150 GB data volume at
   `/dev/oracleoci/oraclevdb`. Don't format it.
2. Run setup. The script expects 120 GB unless told otherwise:
   ```bash
   scp deploy/server/setup.sh nameleaf-prod-admin:
   ssh -t nameleaf-prod-admin sudo bash setup.sh preflight --data-size-gb 150
   ssh -t nameleaf-prod-admin sudo bash setup.sh apply --data-size-gb 150 --format-data-device /dev/oracleoci/oraclevdb
   ```
   Then work through the printed steps: the Oracle security list (TCP 80,
   TCP 443, UDP 443), confirming flow logs are off, the second-terminal login,
   and the `nameleaf-prod` alias.
3. Write `/srv/nameleaf/env/.env.production` from `.env.production.example`:
   the real SITE_URL, `SITE_ADDRESS=localhost` for now, and no Gemini key.
4. On the server, pull the two images we don't build. The scripts never pull,
   so bootstrap fails without them. Take the Postgres digest from the current
   server or the Mac, so pgvector stays at the tested version:
   ```bash
   docker pull pgvector/pgvector@sha256:<digest>
   docker tag pgvector/pgvector@sha256:<digest> pgvector/pgvector:pg17
   docker pull caddy:2.11.4
   ```
5. On the Mac, build and ship ours:
   ```bash
   deploy/images.sh build --site-url https://<site>
   deploy/images.sh ship --alias nameleaf-prod
   ```
6. `deploy/deploy.sh bootstrap nameleaf-prod`: repo + tag, and the db
   container only.
7. Transfer, `roles.sql`, restore and the gate (runbook steps 4–6, from
   `/srv/nameleaf/repo/backend/scripts/publish`, under the publish lock).
8. Deploy through an SSH tunnel. Don't use the server's bare IP: Caddy has no
   certificate for it, so HTTPS fails. In a second terminal on the Mac:
   ```bash
   ssh -N -L 127.0.0.1:8443:127.0.0.1:443 nameleaf-prod
   ```
   Then:
   ```bash
   deploy/deploy.sh deploy nameleaf-prod --base-url https://localhost:8443 --site-url https://<site> --insecure
   ```
   This creates backend, frontend and caddy, waits for health, runs the
   smoke suite, and prunes.
9. Vector parity (report only). The compare runs inside the local copy of the
   image:
   ```bash
   deploy/vector_parity.sh encode --image nameleaf-backend:<sha12> --alias nameleaf-prod --out parity_server.json
   deploy/vector_parity.sh compare --image nameleaf-backend:<sha12> backend/scripts/eval/publishB_baseline/parity/vectors_mac_cpu.json parity_server.json
   ```
10. The from-outside checks setup printed (`curl`, `nmap`).
11. Point DNS at the server, DNS only (no proxy). Then set the real
    `SITE_ADDRESS`, and `WWW_ADDRESS` once the www record points here too, and
    run `make recreate SERVICE=caddy`. Never leave `WWW_ADDRESS` set but
    pointing elsewhere: Caddy can't get its certificate.
12. Backups: as `nameleaf`, configure the rclone remote `nameleaf-backup`
    (`rclone config`), set `BACKUP_RCLONE_PATH` in the env file, and check the
    retention numbers in `/etc/cron.d/nameleaf-backup`. Then test:
    ```bash
    /srv/nameleaf/repo/deploy/server/backup_live.sh --keep-local-days 7 --keep-remote-days 30
    /srv/nameleaf/repo/deploy/server/restore_live_test.sh --dump <file> --scratch-db restoretest_<name>
    ```
    Drop the scratch database yourself (the script prints the command).

## Checking a live site

- Smoke suite (every deploy runs it):
  `python3 deploy/smoke.py --base-url https://<site> --alias nameleaf-prod --site-url https://<site>`.
- Load test:
  `python3 deploy/load_probe.py --base-url https://<site> --alias nameleaf-prod`.
  It warns before rate-limiting your own IP. With the result cache on, repeated
  searches measure cache hits: restart the backend first, or turn the cache off.
- Both need `export SSL_CERT_FILE=/etc/ssl/cert.pem` if Python reports
  `CERTIFICATE_VERIFY_FAILED`.
- If SITE_URL changes: update the server env file and `local.mk`, rebuild with
  `images.sh build --site-url <new>`, then
  `images.sh ship --alias nameleaf-prod --replace-tag` if the commit didn't
  change, then deploy.

## Firewall and Docker

- Published ports (80, 443/tcp+udp, Caddy only) are DNAT'd in the nat table
  and then pass the filter **FORWARD** chain, not INPUT (Docker docs: packets
  are "diverted before it reaches the INPUT and OUTPUT chains").
- Docker adds jumps to `DOCKER-USER` / `DOCKER-FORWARD`, and "rules appended
  to FORWARD will be processed after Docker's rules". So Oracle's final
  `FORWARD REJECT` sits below them.
- The INPUT rules setup adds are belt and braces, and they cover any traffic
  that reaches the host itself.
- Check the order with `iptables -L FORWARD -n --line-numbers` plus the
  outside checks.
- **Never run `netfilter-persistent save` (or `reload`) while Docker is
  running.** A save captures Docker's chains into `rules.v4`. A reload
  flushes them, which cuts off the published ports until Docker is
  restarted. setup.sh saves only before Docker exists, and refuses to edit
  the ruleset afterwards.

## What remains unverified

Settled by the launch, because setup, ship or deploy stops when they fail:
the server facts setup's preflight checks, containerd's storage location, sshd
and fail2ban, matching images across the two image stores, and the published
ports being reachable.

Not run on the server yet:
- the www redirect (`WWW_ADDRESS`) and the result cache
  (`RESULT_CACHE_ENABLED`);
- `restore_reference.sh --live carry-from`, needed for the next publish.
  Rehearse it on the Mac first;
- `restore_live.sh`. `scripts/rehearse_restore_live.sh` passes on the Mac
  against Postgres 17;
- `pins.sh`. `scripts/rehearse_pins.sh` passes on the Mac against Postgres 17;
- loading a real image from parts. It works on the Mac's Docker with a small
  image. If it fails on the server, the whole image is sent instead.

No result recorded in this repo or its notes:
- that an unchanged service's rebuilt image keeps its ID while the Mac's build
  cache holds it;
- on the server: that recreating the backend waits for a running search
  (`stop_grace_period: 330s`), that Caddy still reaches `backend:8000` after the
  backend is recreated alone, and that `docker inspect` shows caddy's
  Caddyfile mounted from the release path, which prune relies on.
