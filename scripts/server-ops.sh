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
#              SITE_URL already exist); ship, which changes nothing on the
#              running site; wait for CI; deploy.sh deploy, which checks CI
#              again. If CI fails, a later deploy clears the unused images.
#   status     deploy.sh status
#   logs       last 200 lines of SERVICE (default backend), then follow
#   rollback   ask, then deploy.sh rollback
#   recreate   recreate SERVICE (caddy, backend or frontend)
#   timing     time searches for WORDS at WIDTH x DEPTH (scripts/e2_timing.py)
#   pins       make the live site's pinned meanings equal the Mac's: show the
#              differences, ask, send, read back (deploy/server/pins.sh).
#              No redeploy needed.
#   pins --saved ID
#              what the admin page runs after a pin is saved. Never asks. Sends
#              at once only if sense ID is the sole difference; otherwise sends
#              nothing, prints the differences and "fingerprint <sha256>", and
#              exits 10. PINS_CONFIRMED=<sha256> sends them all, if they are
#              still the same ones. Exit 11: the SSH key needs its passphrase.
#   admin      the admin page on 127.0.0.1:8501, with sending turned on
#              (NAMELEAF_SEND_PINS=1). Opened any other way, it sends nothing.
#              Stops if anything already listens on that port, on any address.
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

key_is_loaded() {
    local fingerprint loaded
    fingerprint=$(ssh-keygen -lf "$SSH_KEY" | awk '{ print $2 }') || die "could not read the key $SSH_KEY"
    loaded=$(ssh-add -l 2>/dev/null) || true
    case "$loaded" in *"$fingerprint"*) return 0 ;; esac
    return 1
}

# Every SSH call uses BatchMode, so the key must be in ssh-agent first.
load_key() {
    if key_is_loaded; then return 0; fi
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
    caffeinate -is deploy/images.sh ship --alias "$ALIAS" --tag "$tag" \
        || die "shipping failed: nothing was activated. Re-run make deploy"
    wait_for_ci "$sha"
    [[ "$(git rev-parse HEAD)" == "$sha" ]] || die "HEAD moved meanwhile: nothing was activated. Re-run make deploy"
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

# --- pinned meanings ----------------------------------------------------------------

# Keep the md5 and the shortening identical to deploy/server/pins.sh.
MAC_PINS_SQL="SELECT concat_ws(E'\\t', o.sense_id, o.pinned_rank,
                 md5(l.lemma || E'\\x1f' || s.definition),
                 regexp_replace(l.lemma, '\\s+', ' ', 'g'),
                 left(regexp_replace(s.definition, '\\s+', ' ', 'g'), 90))
  FROM sense_admin_overrides o
  JOIN senses s ON s.id = o.sense_id
  JOIN lexemes l ON l.id = s.lexeme_id
 WHERE o.pinned_rank IS NOT NULL
 ORDER BY o.sense_id"

mac_pins() {  # read-only
    docker exec -e PGOPTIONS='-c default_transaction_read_only=on -c lock_timeout=30s' name_generator_db \
        psql -X -q -v ON_ERROR_STOP=1 -U postgres -d name_generator -tA -c "$MAC_PINS_SQL" < /dev/null
}

live_pins() {
    remote "$ALIAS" "$PINS_SH" list < /dev/null
}

check_pins() {  # whose list
    local line re=$'^[1-9][0-9]{0,8}\t[1-9][0-9]{0,3}\t[0-9a-f]{32}\t'
    [[ -n "$2" ]] || return 0
    while IFS= read -r line; do
        [[ "$line" =~ $re ]] || die "$1 pins could not be read (unexpected line: $line): nothing was sent"
    done <<< "$2"
}

wire() {  # list -> the three columns pins.sh takes
    [[ -z "$1" ]] || printf '%s\n' "$1" | cut -f1-3
}

# compare_pins MAC LIVE -> one line per difference, by sense id:
# id, add|change|remove, live rank, Mac rank, Mac md5, live md5, word, definition
compare_pins() {
    awk -F '\t' -v OFS='\t' '
        $1 == "" { next }
        side == "live" { rank[$1] = $2; sum[$1] = $3; text[$1] = $4 OFS $5; next }
        { seen[$1] = 1 }
        !($1 in rank) { print $1, "add", "-", $2, $3, "-", $4, $5; next }
        rank[$1] != $2 || sum[$1] != $3 { print $1, "change", rank[$1], $2, $3, sum[$1], $4, $5 }
        END { for (id in rank) if (!(id in seen)) print id, "remove", rank[id], "-", "-", sum[id], text[id] }
    ' side=live <(printf '%s\n' "$2") side=mac <(printf '%s\n' "$1") | sort -n
}

show_differences() {
    echo "The live site's pins differ from this Mac's:"
    printf '%s\n' "$1" | awk -F '\t' '{
        rank = $2 == "add" ? "rank " $4 : $2 == "remove" ? "was rank " $3 : "rank " $3 " -> " $4
        printf "  %-7s %s (%s, sense %s): %s\n", $2, $7, rank, $1, $8 }'
}

cmd_pins() {
    local saved="" mac live changes fingerprint count rc=0
    if [[ $# -gt 0 ]]; then
        [[ $# -eq 2 && "$1" == "--saved" && "$2" =~ ^[1-9][0-9]{0,8}$ ]] || die "usage: server-ops.sh pins [--saved SENSE_ID]"
        saved="$2"
    fi
    need_server
    PINS_SH="$SRV/repo/deploy/server/pins.sh"
    if [[ -n "$saved" ]]; then
        # No terminal and no password window: fail instead of waiting.
        export SSH_ASKPASS_REQUIRE=never
        key_is_loaded || ssh-add --apple-use-keychain "$SSH_KEY" < /dev/null > /dev/null 2>&1 || {
            echo "ERROR: the SSH key needs its passphrase" >&2
            exit 11
        }
    else
        ensure_docker || die "Docker is not available"
        load_key
    fi

    mac=$(mac_pins) || die "could not read this Mac's pins (is the local database running?): nothing was sent"
    check_pins "this Mac's" "$mac"
    check_reachable "$ALIAS" < /dev/null
    remote "$ALIAS" test -x "$PINS_SH" < /dev/null || rc=$?
    case "$rc" in
        0) ;;
        1) die "the server doesn't have pins.sh yet: deploy first (make deploy)" ;;
        *) die "the connection to the server failed: nothing was sent" ;;
    esac
    live=$(live_pins) || die "could not read the live pins: nothing was sent"
    check_pins "the live" "$live"

    changes=$(compare_pins "$mac" "$live")
    if [[ -z "$changes" ]]; then
        echo "The live site already has this Mac's pins. Nothing to send."
        return 0
    fi
    fingerprint=$(printf '%s\n' "$changes" | shasum -a 256 | cut -d ' ' -f1)
    show_differences "$changes"
    if [[ -z "$saved" ]]; then
        confirm "Send these to the live site?" || { echo "Nothing was sent."; return 0; }
    elif [[ "$(printf '%s\n' "$changes" | cut -f1)" != "$saved" && "${PINS_CONFIRMED:-}" != "$fingerprint" ]]; then
        echo "fingerprint $fingerprint"
        exit 10
    fi

    count=0
    [[ -z "$mac" ]] || count=$(printf '%s\n' "$mac" | wc -l | tr -d ' ')
    wire "$mac" | remote "$ALIAS" "$PINS_SH" apply --count "$count" || die "sending the pins failed: see the error above"
    live=$(live_pins) || die "the pins were sent, but could not be read back: run make pins to check"
    [[ "$(wire "$live")" == "$(wire "$mac")" ]] \
        || die "the pins were sent, but the live site's still differ: run make pins again"
    echo "Done: the live site has this Mac's pins ($count). Reload the site to see them."
}

ADMIN_PORT=8501

# netstat, unlike lsof without sudo, also lists other users' programs.
refuse_busy_port() {
    local listening
    listening=$(netstat -anp tcp) || die "could not check whether port $ADMIN_PORT is free"
    listening=$(printf '%s\n' "$listening" | awk -v port="$ADMIN_PORT" \
        '$6 == "LISTEN" && $4 ~ ("[.]" port "$") { print "  " $4 }')
    [[ -n "$listening" ]] || return 0
    die "port $ADMIN_PORT is already in use, probably by an admin page that is still open:
$listening
Find it:  lsof -nP -iTCP:$ADMIN_PORT -sTCP:LISTEN
Stop it:  press Ctrl-C in its terminal, or run: kill <the PID that lsof shows>
Then run make admin again. Nothing was started or stopped."
}

cmd_admin() {
    need_server
    refuse_busy_port
    ensure_docker || die "Docker is not available"
    start_database || die "the local database did not start"
    (load_key) || echo "WARNING: the page will open, but saved pins won't be sent until the SSH key is loaded (make status)" >&2
    export ALIAS SSH_KEY NAMELEAF_SEND_PINS=1
    unset SITE_URL
    cd backend
    exec .venv/bin/streamlit run app/review_ui/sense_admin_app.py --server.address 127.0.0.1 --server.port "$ADMIN_PORT"
}

case "${1:-}" in
    pins) shift; cmd_pins "$@" ;;
    deploy|status|logs|rollback|recreate|timing|admin) "cmd_$1" ;;
    *) die "usage: server-ops.sh deploy|status|logs|rollback|recreate|timing|pins|admin" ;;
esac
