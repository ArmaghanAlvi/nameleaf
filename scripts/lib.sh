# shellcheck shell=bash
# Shared by dev.sh and server-ops.sh. Sourced, never run. Must work under
# macOS's /bin/bash 3.2.

# ensure_docker: open Docker Desktop if the engine isn't answering, then wait.
ensure_docker() {
    docker info > /dev/null 2>&1 && return 0
    echo "Docker isn't running: opening Docker Desktop"
    open -a Docker || { echo "ERROR: could not open Docker Desktop" >&2; return 1; }
    local tries=0
    until docker info > /dev/null 2>&1; do
        tries=$((tries + 1))
        if (( tries >= 60 )); then
            echo "ERROR: Docker did not start in time" >&2
            return 1
        fi
        sleep "${NAMELEAF_POLL_SECONDS:-3}"
    done
}

# start_database: the local development database, up and answering. Run from
# the repo root.
start_database() {
    docker compose -f docker-compose.yml up -d db || return 1
    local tries=0
    until docker compose -f docker-compose.yml exec -T db pg_isready -q -U postgres; do
        tries=$((tries + 1))
        (( tries < 60 )) || { echo "ERROR: the database is not ready" >&2; return 1; }
        sleep "${NAMELEAF_POLL_SECONDS:-1}"
    done
}
