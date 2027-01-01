#!/usr/bin/env bash
# Rehearse deploy/server/pins.sh on a real Postgres 17.
#
#   scripts/rehearse_pins.sh
#
# Takes no arguments on purpose. Everything happens in a container this script
# creates (its own name, no named volume, a random port on 127.0.0.1) and
# removes when it ends, so it can't touch the master database. The real pins.sh
# runs against a temporary stand-in for /srv/nameleaf.
#
# Exit codes: 0 every check passed; anything else, a check or command failed.
set -Eeuo pipefail

[[ $# -eq 0 ]] || { echo "usage: rehearse_pins.sh (no arguments)" >&2; exit 2; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON="$ROOT/backend/.venv/bin/python"
IMAGE="pgvector/pgvector:pg17"
NAME="nameleaf-rehearse-pins-$$"
DB="name_generator_rehearsal"
TMP="$(mktemp -d)"
PG_PASSWORD="$(openssl rand -hex 16)"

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

pins() {  # arguments of pins.sh; stdin passed through
    PATH="$TMP/bin:$PATH" NAMELEAF_SRV="$TMP/srv" bash "$ROOT/deploy/server/pins.sh" "$@"
}

overrides() { sql "SELECT * FROM sense_admin_overrides ORDER BY sense_id"; }
# Everything pins.sh must leave alone.
untouched() {
    sql "SELECT sense_id, is_hidden, label_override, definition_override, notes
           FROM sense_admin_overrides WHERE sense_id <= 4 ORDER BY sense_id;
         SELECT md5(string_agg(s::text, '|' ORDER BY id)) FROM senses s;
         SELECT md5(string_agg(l::text, '|' ORDER BY id)) FROM lexemes l;"
}
md5_of() { sql "SELECT md5(l.lemma || E'\\x1f' || s.definition) FROM senses s JOIN lexemes l ON l.id = s.lexeme_id WHERE s.id = $1"; }
line() { printf '%s\t%s\t%s\n' "$1" "$2" "${3:-$(md5_of "$1")}"; }

must_fail_unchanged() {  # label count expected-message < list
    local before rc=0
    before=$(overrides)
    pins apply --count "$2" > "$TMP/out.txt" 2>&1 || rc=$?
    [[ "$rc" == 4 || "$rc" == 2 ]] || { cat "$TMP/out.txt"; fail "$1: exit $rc"; }
    grep -q "$3" "$TMP/out.txt" || { cat "$TMP/out.txt"; fail "$1: wrong message"; }
    [[ "$(overrides)" == "$before" ]] || fail "$1: the table changed"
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

step "create the tables and six meanings"
docker exec "$NAME" psql -X -q -U postgres -d postgres -c "CREATE DATABASE $DB"
REHEARSAL_URL="postgresql+psycopg://postgres:$PG_PASSWORD@127.0.0.1:$PORT/$DB" \
    "$PYTHON" "$ROOT/scripts/rehearse_counting.py" setup
# The app fills in defaults itself; production's table, built by migrations,
# has these in the database.
sql "ALTER TABLE sense_admin_overrides ALTER is_hidden SET DEFAULT false, ALTER notes SET DEFAULT '',
                                       ALTER updated_at SET DEFAULT now();
     INSERT INTO senses SELECT (jsonb_populate_record(s, jsonb_build_object('id', n, 'sense_index', n,
            'source_locator', 'e:' || n, 'definition', E'Tab\\there, \"quotes\", it''s \\u00e9 ' || n))).*
       FROM senses s, generate_series(2, 6) n WHERE s.id = 1;
     INSERT INTO sense_admin_overrides (sense_id, is_hidden, pinned_rank, label_override, definition_override, notes, updated_at)
     VALUES (1, false, 1, 'L1', 'D1', 'n1', '2026-01-01'), (2, true, 2, NULL, 'D2', 'n2', '2026-01-01'),
            (3, false, NULL, 'L3', NULL, 'n3', '2026-01-01'), (4, false, 4, 'L4', 'D4', 'n4', '2026-01-01');"

step "prepare the stand-in server"
mkdir -p "$TMP/bin" "$TMP/srv/env" "$TMP/repo/deploy/server"
ln -s "$TMP/repo" "$TMP/srv/repo"
cat > "$TMP/srv/env/.env.production" << EOF
POSTGRES_USER=postgres
DATABASE_URL=postgresql+psycopg://nameleaf_app:unused@db:5432/$DB
EOF
printf '#!/bin/sh\necho "%s"\n' "$NAME" > "$TMP/repo/deploy/server/compose.sh"
# macOS has no flock; this takes the same lock on the same file descriptor,
# without waiting.
cat > "$TMP/bin/flock" << 'EOF'
#!/usr/bin/env python3
import fcntl, sys
try:
    fcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(1)
EOF
chmod +x "$TMP/bin/flock" "$TMP/repo/deploy/server/compose.sh"

step "list"
pins list | tee "$TMP/list.txt"
[[ "$(cut -f1,2 "$TMP/list.txt" | tr '\t\n' ': ')" == "1:1 2:2 4:4 " ]] || fail "wrong pins listed"
[[ "$(awk -F '\t' '{ print NF }' "$TMP/list.txt" | sort -u)" == 5 ]] || fail "a definition broke the columns"
[[ "$(sed -n 2p "$TMP/list.txt" | cut -f3)" == "$(md5_of 2)" ]] || fail "wrong md5"
pass "the three pins, one line each, five columns"

step "refusals"
{ line 5 1; line 999 1 "$(md5_of 1)"; line 6 1 00000000000000000000000000000000; } > "$TMP/bad.txt"
must_fail_unchanged "one good, one unknown, one wrong md5" 3 \
    "sense 6 has a different word or definition, sense 999 does not exist" < "$TMP/bad.txt"
line 1 1 > "$TMP/short.txt"
must_fail_unchanged "a list cut off on the way" 3 "expected 3 pins but received 1" < "$TMP/short.txt"
(
    exec 9> "$TMP/srv/publish.lock"
    "$TMP/bin/flock" -n 9
    must_fail_unchanged "the publish lock is held" 1 "a publish or backup is running" < "$TMP/short.txt"
)
# A write that fails half-way: the unpinning runs first, then this stops it.
sql "ALTER TABLE sense_admin_overrides ADD CONSTRAINT rehearsal CHECK (pinned_rank <> 77) NOT VALID"
line 5 77 > "$TMP/half.txt"
must_fail_unchanged "a write that fails half-way" 1 "nothing was changed" < "$TMP/half.txt"
sql "ALTER TABLE sense_admin_overrides DROP CONSTRAINT rehearsal"

step "add 5, change 2, give 3 back a pin, remove 4, keep 1"
before=$(untouched)
{ line 1 1; line 2 9; line 3 3; line 5 5; } > "$TMP/good.txt"
pins apply --count 4 < "$TMP/good.txt"
[[ "$(pins list | cut -f1-3)" == "$(cat "$TMP/good.txt")" ]] || fail "the pins read back differ"
[[ "$(untouched)" == "$before" ]] || fail "something besides the pins changed"
pass "the pins match; is_hidden, text overrides, notes, senses and lexemes are unchanged"
[[ "$(sql "SELECT string_agg(sense_id::text, ',' ORDER BY sense_id) FROM sense_admin_overrides WHERE updated_at < '2026-06-01'")" == 1 ]] \
    || fail "updated_at is wrong"
pass "updated_at moved only where a pin changed"

step "an empty list removes every pin and no row"
pins apply --count 0 < /dev/null
[[ -z "$(pins list)" && "$(sql "SELECT count(*) FROM sense_admin_overrides")" == 5 ]] || fail "wrong rows left"
[[ "$(untouched)" == "$before" ]] || fail "something besides the pins changed"
pass "no pins left, all five rows kept"

echo
echo "REHEARSAL PASS"
