#!/usr/bin/env bash
# dev.sh -- the local database, API (:8000) and web (:3000) together
# (`make dev`). Ctrl-C, or either server stopping, stops both servers. The
# database keeps running; nothing here stops or changes it.
#
# Exit codes: 0 stopped by Ctrl-C; 1 a server stopped by itself, or the
# database or Docker didn't start.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
# shellcheck source-path=SCRIPTDIR source=lib.sh
source scripts/lib.sh

ensure_docker || exit 1
docker compose -f docker-compose.yml up -d db
tries=0
until docker compose -f docker-compose.yml exec -T db pg_isready -q -U postgres; do
    tries=$((tries + 1))
    (( tries < 60 )) || { echo "ERROR: the database is not ready" >&2; exit 1; }
    sleep "${NAMELEAF_POLL_SECONDS:-1}"
done

stopping=0
trap 'stopping=1' INT TERM HUP

# Job control gives each server its own process group, so stopping one also
# stops its children (uvicorn's reloader, npm's node).
set -m
(cd backend && exec .venv/bin/uvicorn app.main:app --reload) < /dev/null &
api=$!
(cd frontend && exec npm run dev) < /dev/null &
web=$!
set +m

while (( ! stopping )) && kill -0 "$api" 2>/dev/null && kill -0 "$web" 2>/dev/null; do
    sleep 1 || true
done
(( stopping )) || echo "A server stopped by itself (see above): stopping the other"

trap '' INT TERM HUP
for pid in "$api" "$web"; do
    kill -TERM -- "-$pid" 2>/dev/null || true
done
for _ in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 -- "-$api" 2>/dev/null || kill -0 -- "-$web" 2>/dev/null || break
    sleep 1
done
for pid in "$api" "$web"; do
    kill -KILL -- "-$pid" 2>/dev/null || true
done
wait 2>/dev/null || true
echo "API and web stopped (the database is still running)"
(( stopping )) || exit 1
