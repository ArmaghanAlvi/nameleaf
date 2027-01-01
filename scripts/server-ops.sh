#!/usr/bin/env bash
# server-ops.sh -- the Makefile's server targets. Wraps deploy/images.sh and
# deploy/deploy.sh; run by the user, never by Claude Code (CLAUDE.md Safety
# rule 2).
#
# Settings come from the environment (the Makefile passes local.mk's):
#   SITE_URL  the site's https address      ALIAS  the SSH alias
#   SSH_KEY   the private key for ALIAS
#
#   deploy     the full redeploy of main, safe to re-run after a failure:
#              refuse a dirty tree; ask, then push main if needed; Docker; SSH
#              key; build (skipped when both images for this commit and
#              SITE_URL already exist); wait for CI; ship; deploy.sh deploy.
#   status     deploy.sh status
#   logs       last 200 lines of SERVICE (default backend), then follow
#   rollback   ask, then deploy.sh rollback
#   recreate   recreate SERVICE (caddy, backend or frontend)
#   timing     time searches for WORDS at WIDTH x DEPTH (scripts/e2_timing.py)
#
# Exit codes (deploy, rollback): deploy.sh's own code, unchanged. 1 and 3
# only ever come from deploy.sh; every failure before it exits 2.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# shellcheck source-path=SCRIPTDIR source=../deploy/lib.sh
source deploy/lib.sh
# shellcheck source-path=SCRIPTDIR source=lib.sh
source scripts/lib.sh

SITE_URL="${SITE_URL:-}"
SITE_URL="${SITE_URL%/}"
ALIAS="${ALIAS:-}"
SSH_KEY="${SSH_KEY:-}"

# --- shared steps -------------------------------------------------------------

need() {  # NAME VALUE
    [[ -n "$2" ]] || die "$1 is not set: copy local.mk.example to local.mk (repo root) and fill it in"
}

need_site() {
    need SITE_URL "$SITE_URL"
    refuse_site_url "$SITE_URL"
    # Python's HTTPS (smoke.py, e2_timing.py) needs a CA bundle on macOS.
    export SSL_CERT_FILE=/etc/ssl/cert.pem
}

need_server() {
    need ALIAS "$ALIAS"
    valid_alias "$ALIAS"
    need SSH_KEY "$SSH_KEY"
    case "$SSH_KEY" in \~/*) SSH_KEY="$HOME/${SSH_KEY#*/}" ;; esac
    [[ -f "$SSH_KEY" ]] || die "SSH_KEY: no such file: $SSH_KEY"
}

# Every SSH call uses BatchMode, so the key must be in ssh-agent first.
load_key() {
    local fingerprint loaded
    fingerprint=$(ssh-keygen -lf "$SSH_KEY" | awk '{ print $2 }') || die "could not read the key $SSH_KEY"
    loaded=$(ssh-add -l 2>/dev/null) || true
    case "$loaded" in *"$fingerprint"*) return 0 ;; esac
    note "loading the SSH key"
    ssh-add --apple-use-keychain "$SSH_KEY" || die "could not load the SSH key"
}

confirm() {  # question -- anything but y/yes, or no input, means no
    local answer=""
    printf '%s [y/N] ' "$1"
    read -r answer || true
    case "$answer" in y|Y|yes|YES) return 0 ;; esac
    return 1
}

# --- deploy ---------------------------------------------------------------------

push_if_needed() {  # sha
    local origin
    origin=$(git ls-remote origin refs/heads/main | cut -f1) || die "could not reach origin"
    [[ -n "$origin" ]] || die "could not read origin's main"
    [[ "$origin" != "$1" ]] || return 0
    git merge-base --is-ancestor "$origin" "$1" 2>/dev/null \
        || die "origin's main has commits this checkout doesn't: pull first"
    echo "Not pushed yet:"
    git --no-pager log --oneline "$origin..$1"
    confirm "Push main to origin?" || die "main is not pushed: nothing was deployed"
    git push origin main || die "git push failed"
}

images_built() {  # tag
    docker image inspect "nameleaf-backend:$1" > /dev/null 2>&1 || return 1
    [[ "$(docker image inspect --format "$SITE_URL_FORMAT" "nameleaf-frontend:$1" 2>/dev/null)" == "$SITE_URL" ]]
}

# Same rule as deploy.sh: at least one run, and every run "completed success".
wait_for_ci() {  # sha
    local runs="" bad tries=0 none=0 errors=0
    note "waiting for CI on $1"
    while :; do
        if runs=$(gh run list --commit "$1" --json status,conclusion --jq '.[] | .status + " " + .conclusion'); then
            errors=0
            bad=$(printf '%s\n' "$runs" | grep '^completed ' | grep -v '^completed success$' || true)
            [[ -z "$bad" ]] || die "CI failed for $1 ($(printf '%s' "$bad" | tr '\n' ';')): see 'gh run list --commit $1'"
            if [[ -z "$runs" ]]; then
                none=$((none + 1))
                (( none < 20 )) || die "no CI run appeared for $1"
            elif ! printf '%s\n' "$runs" | grep -qv '^completed success$'; then
                note "CI passed"
                return 0
            fi
        else
            errors=$((errors + 1))
            (( errors < 5 )) || die "gh run list keeps failing (is gh installed and signed in?)"
        fi
        tries=$((tries + 1))
        (( tries < 240 )) || die "CI is still not finished for $1: re-run make deploy later"
        sleep "${NAMELEAF_POLL_SECONDS:-15}"
    done
}

explain() {  # deploy.sh's exit code
    case "$1" in
        0) echo "deploy.sh exit code 0: done" ;;
        1) echo "deploy.sh exit code 1: activation, health or smoke test failed. See above; 'make rollback' goes back" >&2 ;;
        2) echo "deploy.sh exit code 2: refused before activating anything. Fix the error above and re-run" >&2 ;;
        3) echo "deploy.sh exit code 3: deployed and smoke-tested; only the clean-up of old images failed" >&2 ;;
        *) echo "deploy.sh exit code $1: unexpected (SSH dropped?). Check 'make status', then re-run" >&2 ;;
    esac
}

cmd_deploy() {
    local sha tag rc=0
    need_site
    need_server
    [[ "$(git rev-parse --abbrev-ref HEAD)" == "main" ]] || die "not on main: deploys run only from main"
    tree_is_clean || die "the working tree is dirty: commit first"
    sha=$(git rev-parse HEAD)
    tag=$(head_tag)
    push_if_needed "$sha"
    ensure_docker || die "Docker is not available"
    load_key
    if images_built "$tag"; then
        note "images for $tag are already built, skipping the build"
    else
        deploy/images.sh build --site-url "$SITE_URL" || die "the image build failed: nothing was deployed"
    fi
    wait_for_ci "$sha"
    [[ "$(git rev-parse HEAD)" == "$sha" ]] || die "HEAD moved while building: re-run make deploy"
    caffeinate -is deploy/images.sh ship --alias "$ALIAS" --tag "$tag" \
        || die "shipping failed: nothing was activated. Re-run make deploy"
    caffeinate -is deploy/deploy.sh deploy "$ALIAS" --base-url "$SITE_URL" --site-url "$SITE_URL" || rc=$?
    explain "$rc"
    exit "$rc"
}

# --- the other commands -----------------------------------------------------------

cmd_rollback() {
    local rc=0
    need_site
    need_server
    confirm "Roll $ALIAS back to the previous deployed tag?" || die "nothing was rolled back"
    load_key
    caffeinate -is deploy/deploy.sh rollback "$ALIAS" --base-url "$SITE_URL" || rc=$?
    (( rc == 0 )) || echo "deploy.sh exit code $rc: see above and 'make status'" >&2
    exit "$rc"
}

cmd_status() {
    need_server
    load_key
    deploy/deploy.sh status "$ALIAS"
}

cmd_logs() {
    local service="${SERVICE:-backend}"
    case "$service" in
        caddy|backend|frontend|db) ;;
        *) die "SERVICE must be caddy, backend, frontend or db (got '$service')" ;;
    esac
    need_server
    load_key
    remote "$ALIAS" nameleaf-compose logs --tail 200 --follow "$service"
}

cmd_recreate() {
    case "${SERVICE:-}" in
        caddy|backend|frontend) ;;
        *) die "SERVICE must be caddy, backend or frontend (got '${SERVICE:-}')" ;;
    esac
    need_server
    load_key
    remote "$ALIAS" nameleaf-compose up -d --no-deps --no-build --pull never "$SERVICE"
}

cmd_timing() {
    need_site
    [[ -n "${WORDS:-}" ]] || die "WORDS is required, e.g. make timing WORDS=brave,light"
    python3 scripts/e2_timing.py --base-url "$SITE_URL" --words "$WORDS" \
        --width "${WIDTH:-1}" --depth "${DEPTH:-1}"
}

case "${1:-}" in
    deploy|status|logs|rollback|recreate|timing) "cmd_$1" ;;
    *) die "usage: server-ops.sh deploy|status|logs|rollback|recreate|timing" ;;
esac
