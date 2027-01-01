#!/usr/bin/env bash
# Rehearse the meaning counters on a real Postgres 17: overlapping picks, and
# deploy/server/restore_live.sh.
#
#   scripts/rehearse_restore_live.sh
#
# Takes no arguments on purpose. Everything happens in a container this script
# creates (its own name, no named volume, a random port on 127.0.0.1) and
# removes when it ends, so it can't touch the master database. The real
# restore_live.sh runs against a temporary stand-in for /srv/nameleaf.
#
# Exit codes: 0 every check passed; anything else, a check or command failed.
set -Eeuo pipefail

[[ $# -eq 0 ]] || { echo "usage: rehearse_restore_live.sh (no arguments)" >&2; exit 2; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON="$ROOT/backend/.venv/bin/python"
PUBLISH="$ROOT/backend/scripts/publish"
IMAGE="pgvector/pgvector:pg17"
NAME="nameleaf-rehearse-live-$$"
DB="name_generator_rehearsal"
TMP="$(mktemp -d)"
PG_PASSWORD="$(openssl rand -hex 16)"
export NAMELEAF_ADMIN_PASSWORD NAMELEAF_APP_PASSWORD
NAMELEAF_ADMIN_PASSWORD="$(openssl rand -hex 16)"
NAMELEAF_APP_PASSWORD="$(openssl rand -hex 16)"

cleanup() {
    docker rm -f -v "$NAME" > /dev/null 2>&1 || true
    rm -rf "$TMP"
}
trap cleanup EXIT

step() { echo; echo "== $*"; }
pass() { echo "PASS: $*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

sql() {  # statement
    docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$DB" -tA -c "$1" < /dev/null
}

# Every row of the four tables and the state of their id counters.
snapshot() {
    sql "SELECT 'stats', t FROM live.sense_selection_stats t ORDER BY t;
         SELECT 'events', t FROM live.sense_selection_events t ORDER BY t;
         SELECT 'word_stats', t FROM live.word_search_stats t ORDER BY t;
         SELECT 'word_events', t FROM live.word_search_events t ORDER BY t;
         SELECT 'seq', last_value, is_called FROM live.sense_selection_events_id_seq;
         SELECT 'seq', last_value, is_called FROM live.word_search_stats_id_seq;
         SELECT 'seq', last_value, is_called FROM live.word_search_events_id_seq;"
}

restore() {  # dump -> runs the real script
    sleep 1  # the undo file's name has one-second resolution
    PATH="$TMP/bin:$PATH" NAMELEAF_SRV="$TMP/srv" NAMELEAF_BACKUP_ROOT="$TMP/backups" \
        bash "$ROOT/deploy/server/restore_live.sh" --dump "$1" --confirm-db "$DB"
}

must_fail_unchanged() {  # label dump expected-message
    local before rc=0
    before=$(snapshot)
    restore "$2" > "$TMP/out.txt" 2>&1 || rc=$?
    [[ "$rc" == 4 ]] || { cat "$TMP/out.txt"; fail "$1: exit $rc, expected 4"; }
    grep -q "$3" "$TMP/out.txt" || { cat "$TMP/out.txt"; fail "$1: wrong message"; }
    [[ "$(snapshot)" == "$before" ]] || fail "$1: the tables changed"
    pass "$1: refused, nothing changed"
}

step "start a throwaway Postgres 17 ($NAME)"
docker run -d --rm --pull never --name "$NAME" -p 127.0.0.1::5432 \
    -e POSTGRES_PASSWORD="$PG_PASSWORD" "$IMAGE" > /dev/null
for _ in $(seq 60); do
    # -h: the image's first, temporary server listens on the socket only.
    docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U postgres && break
    sleep 0.5
done
docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U postgres || fail "Postgres did not start"
PORT=$(docker port "$NAME" 5432/tcp | sed -n '1s/.*://p')
[[ "$PORT" =~ ^[0-9]+$ && "$PORT" != 5433 ]] || fail "unexpected port '$PORT'"

step "create the tables, roles and production grants"
docker exec -i -e NAMELEAF_ADMIN_PASSWORD -e NAMELEAF_APP_PASSWORD "$NAME" \
    psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres < "$PUBLISH/roles.sql" > /dev/null
docker exec "$NAME" psql -X -q -U postgres -d postgres -c "CREATE DATABASE $DB OWNER nameleaf_admin"
REHEARSAL_URL="postgresql+psycopg://postgres:$PG_PASSWORD@127.0.0.1:$PORT/$DB" \
    "$PYTHON" "$ROOT/scripts/rehearse_counting.py" setup
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$DB" -v db="$DB" \
    < "$PUBLISH/grants.sql" > /dev/null

step "overlapping picks, as nameleaf_app"
REHEARSAL_URL="postgresql+psycopg://nameleaf_app:$NAMELEAF_APP_PASSWORD@127.0.0.1:$PORT/$DB" \
    "$PYTHON" "$ROOT/scripts/rehearse_counting.py" picks
pass "no errors, and the counts are exact"

step "prepare the stand-in server"
mkdir -p "$TMP/bin" "$TMP/srv/env" "$TMP/repo/deploy/server" "$TMP/backups"
ln -s "$TMP/repo" "$TMP/srv/repo"
cat > "$TMP/srv/env/.env.production" << EOF
POSTGRES_USER=postgres
DATABASE_URL=postgresql+psycopg://nameleaf_app:unused@db:5432/$DB
EOF
printf '#!/bin/sh\necho "%s"\n' "$NAME" > "$TMP/repo/deploy/server/compose.sh"
# macOS has no flock; this takes the same lock on the same file descriptor.
cat > "$TMP/bin/flock" << 'EOF'
#!/usr/bin/env python3
import fcntl, sys
try:
    fcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(1)
EOF
chmod +x "$TMP/bin/flock" "$TMP/repo/deploy/server/compose.sh"

step "back up, change everything, restore"
sql "INSERT INTO live.sense_selection_stats VALUES (2, 7, now()), (3, 1, NULL);
     INSERT INTO live.sense_selection_events (sense_id, query_text) VALUES (1, 'x');
     INSERT INTO live.word_search_stats (language_id, normalized_lemma, search_count) VALUES (1, 'brave', 7);
     INSERT INTO live.word_search_events (language_id, query_text, normalized_query)
         SELECT 1, md5(random()::text), 'x' FROM generate_series(1, 3000);"
# The same command as backup_live.sh.
docker exec -e PGOPTIONS='-c lock_timeout=30s' "$NAME" \
    pg_dump -U postgres -d "$DB" -n live -Fc --lock-wait-timeout=30s > "$TMP/good.dump"
original=$(snapshot)
sql "UPDATE live.sense_selection_stats SET selection_count = selection_count + 100;
     INSERT INTO live.sense_selection_stats VALUES (4, 9, now());
     INSERT INTO live.sense_selection_events (sense_id, query_text) VALUES (4, 'y'), (4, 'z');
     UPDATE live.word_search_stats SET search_count = 99;
     DELETE FROM live.word_search_events WHERE id % 2 = 0;"
changed=$(snapshot)
[[ "$changed" != "$original" ]] || fail "the change did nothing"
restore "$TMP/good.dump" | tee "$TMP/restore.txt"
[[ "$(snapshot)" == "$original" ]] || fail "the restored tables differ from the backup"
pass "rows and id counters match the backup"

step "undo it with the printed command"
undo=$(sed -n 's/.*--dump \(.*pre_restore_[^ ]*\) --confirm-db.*/\1/p' "$TMP/restore.txt")
[[ -s "$undo" ]] || fail "no undo command was printed"
restore "$undo" > /dev/null
[[ "$(snapshot)" == "$changed" ]] || fail "the undo did not bring the changed rows back"
pass "the undo brought back what was there before"

step "broken backups"
size=$(wc -c < "$TMP/good.dump")
head -c "$((size / 2))" "$TMP/good.dump" > "$TMP/cut.dump"
must_fail_unchanged "a backup cut off half-way" "$TMP/cut.dump" "could not be read to the end"

# word_search_stats loads last, so the other three are already replaced when
# this row is refused.
sql "ALTER TABLE live.word_search_stats ADD CONSTRAINT rehearsal CHECK (search_count <> 7) NOT VALID"
must_fail_unchanged "a load that fails after emptying the tables" "$TMP/good.dump" "was rolled back"

left=$(docker exec "$NAME" sh -c 'ls /tmp | grep -c restore_live_ || true')
[[ "$left" == 0 ]] || fail "$left SQL file(s) left in the container"
pass "no temporary files left in the container"

echo
echo "REHEARSAL PASS"
