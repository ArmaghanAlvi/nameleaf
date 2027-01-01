#!/usr/bin/env bash
# restore_live.sh -- replace the meaning counts (schema `live`) in the CURRENT
# database with a backup.
#
#   restore_live.sh --dump FILE --confirm-db NAME
#
# NAME must be the database in DATABASE_URL: typing it is the confirmation.
# The backend can stay up: a pick it can't count meanwhile is dropped, and the
# search still succeeds. To only test a dump, use restore_live_test.sh.
#
# Steps:
#   1. Take /srv/nameleaf/publish.lock (backups and publish steps use it too).
#   2. Check that the dump holds data for all four `live` tables. One that
#      doesn't would empty a table and put nothing back.
#   3. Save the current `live` to
#      /mnt/data/backups/live/pre_restore_<db>_<UTC>.dump. The nightly
#      clean-up doesn't cover these files: delete them by hand.
#   4. Turn the dump into an SQL file inside the db container, and check that
#      it worked BEFORE touching a table. (Piped straight into psql, a dump
#      that breaks off half-way looks like a short one, and is committed.)
#   5. Empty the four tables and load the file in ONE transaction, so an error
#      leaves the old rows in place.
#   6. Print the row counts before and after, and the command that undoes it.
#
# Exit codes: 0 restored; 2 usage, refusal or precondition; 4 a step failed and
# nothing was changed; other non-zero: a failed command (set -e).
#
# Rehearsed on the Mac by scripts/rehearse_restore_live.sh.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

BACKUP_ROOT="${NAMELEAF_BACKUP_ROOT:-/mnt/data/backups}"
TABLES=(sense_selection_stats sense_selection_events word_search_stats word_search_events)

failed() {
    echo "ERROR: $*; nothing was changed" >&2
    exit 4
}

dump="" confirm=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        --dump) require_arg --dump "${2:-}"; dump="$2"; shift 2 ;;
        --confirm-db) require_arg --confirm-db "${2:-}"; confirm="$2"; shift 2 ;;
        *) die "unknown argument: $1 (usage: restore_live.sh --dump FILE --confirm-db NAME)" ;;
    esac
done
require_arg --dump "$dump"
require_arg --confirm-db "$confirm"
[[ -s "$dump" ]] || die "no such dump file (or empty): $dump"
[[ -r "$ENV_FILE" ]] || die "cannot read the server env file under $SRV/env"

db=$(db_from_url "$(env_value DATABASE_URL)")
[[ "$db" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "DATABASE_URL in the server env file has no valid database name"
[[ "$confirm" == "$db" ]] || die "refusing: --confirm-db '$confirm' is not the current database"
user=$(env_value POSTGRES_USER)
[[ -n "$user" ]] || die "POSTGRES_USER is not set in the server env file"

take_lock "$PUBLISH_LOCK"

cid=$(compose ps -q db)
[[ -n "$cid" ]] || die "no running db container (nameleaf-compose ps -q db is empty)"

in_db() {  # command...; stdin passed through
    docker exec -i -e PGOPTIONS='-c lock_timeout=30s' "$cid" "$@"
}

print_counts() {  # label
    local table count
    echo "$1:"
    for table in "${TABLES[@]}"; do
        count=$(in_db psql -X -v ON_ERROR_STOP=1 -U "$user" -d "$db" -tA \
            -c "SELECT count(*) FROM live.$table" < /dev/null)
        printf '  live.%s\t%s\n' "$table" "$count"
    done
}

contents=$(in_db pg_restore -l < "$dump") || die "not a readable backup: $dump"
for table in "${TABLES[@]}"; do
    [[ "$contents" == *"TABLE DATA live $table "* ]] \
        || die "refusing: the dump has no data section for live.$table"
done

print_counts "rows in $db before"

stamp=$(date -u +%Y%m%dT%H%M%SZ)
undo="$BACKUP_ROOT/live/pre_restore_${db}_${stamp}.dump"
[[ ! -e "$undo" ]] || die "$undo already exists; try again in a second"
mkdir -p "$BACKUP_ROOT/live"
note "saving the current live to $undo"
if ! in_db pg_dump -U "$user" -d "$db" -n live -Fc --lock-wait-timeout=30s \
        < /dev/null > "$undo.tmp" || [[ ! -s "$undo.tmp" ]]; then
    rm -f "$undo.tmp"
    failed "could not save the current live"
fi
mv "$undo.tmp" "$undo"

sql="/tmp/restore_live_$stamp.sql"
trap 'docker exec "$cid" rm -f "$sql" || true' EXIT
note "reading ${dump##*/}"
in_db pg_restore --data-only -n live -f "$sql" < "$dump" \
    || failed "the dump could not be read to the end"

note "restoring into $db"
# TRUNCATE comes first and takes every lock needed, under the 30 s timeout
# (the dump's own SQL then sets lock_timeout to 0).
list=$(printf ', live.%s' "${TABLES[@]}")
in_db psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d "$db" --single-transaction \
    -c "TRUNCATE ${list#, }" -f "$sql" < /dev/null > /dev/null \
    || failed "the restore failed and was rolled back"

print_counts "rows in $db after"
echo
echo "Restored. To undo it:"
echo "  $SCRIPT_DIR/restore_live.sh --dump $undo --confirm-db $db"
echo "Delete that file by hand once you no longer need it."
