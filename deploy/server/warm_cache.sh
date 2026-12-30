#!/usr/bin/env bash
# warm_cache.sh -- keep the search data in memory (E2, D7 timings).
#
# The server's data volume is slow at random reads: a search for a word not
# seen before took ~75 s with nothing in memory, and ~20-30 s with the vector
# index loaded. This reads the files a search uses most, in order, so Linux
# keeps them in its page cache. When they are already there it takes seconds.
#
# READ-ONLY: it runs one SELECT for the file names and reads the files. It
# changes nothing in the database and needs no extension.
#
#   warm_cache.sh [--max-mb N] [--verbose]
#       Loads, in this order, until N MB (default 7400) would be exceeded:
#       the HNSW index; sense_embeddings' rows, other indexes and TOAST index;
#       the indexes of senses; lexemes and its indexes.
#
# Cron (setup.sh writes /etc/cron.d/nameleaf-warm-cache): after a reboot and
# every 10 minutes, which also covers a database restart. It prints a line
# only when it had to read from disk (10 s or more), when --verbose is given,
# or on an error, so the log stays small.
#
# Skips quietly (exit 0) while another copy runs, or while a publish step or
# a backup holds the publish lock.
#
# Exit codes: 0 ok or skipped; 2 usage or precondition; other non-zero: a
# failed command (set -e).
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

max_mb=7400
verbose=0
while [[ $# -gt 0 ]]; do
    case "$1" in
        --max-mb) max_mb="${2:-}"; shift; [[ $# -eq 0 ]] || shift ;;
        --verbose) verbose=1; shift ;;
        *) die "usage: warm_cache.sh [--max-mb N] [--verbose]" ;;
    esac
done
[[ "$max_mb" =~ ^[1-9][0-9]{0,5}$ ]] || die "--max-mb must be a positive integer"

say() { (( ! verbose )) || note "$*"; }

exec 9>"$STATE/warm_cache.lock"
flock -n 9 || { say "skipped: already running"; exit 0; }
# Only look at the publish lock; holding it could make a backup skip.
if ! ( flock -n 8 ) 8>>"$PUBLISH_LOCK"; then
    say "skipped: publish lock held"
    exit 0
fi

db=$(db_from_url "$(env_value DATABASE_URL)")
[[ "$db" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "DATABASE_URL in the server env file has no valid database name"
user=$(env_value POSTGRES_USER)
[[ -n "$user" ]] || die "POSTGRES_USER is not set in the server env file"
cid=$(compose ps -q db)
[[ -n "$cid" ]] || die "no running db container"

# Runs inside the db container: find the files, then read them.
read_files() {
    docker exec -i "$cid" bash -s -- "$user" "$db" "$max_mb" <<'EOF'
set -euo pipefail
user="$1"; db="$2"; max_mb="$3"
cd "$PGDATA"
files=$(PGOPTIONS='-c default_transaction_read_only=on -c lock_timeout=5s' \
    psql -X -v ON_ERROR_STOP=1 -U "$user" -d "$db" -At <<SQL
WITH hot(prio, oid) AS (
    SELECT 1, 'public.ix_sense_embeddings_embedding_hnsw'::regclass::oid
    UNION ALL SELECT 2, 'public.sense_embeddings'::regclass::oid
    UNION ALL SELECT 3, indexrelid FROM pg_index
        WHERE indrelid = 'public.sense_embeddings'::regclass
          AND indexrelid <> 'public.ix_sense_embeddings_embedding_hnsw'::regclass
    UNION ALL SELECT 4, i.indexrelid FROM pg_index i
        JOIN pg_class c ON c.reltoastrelid = i.indrelid
        WHERE c.oid = 'public.sense_embeddings'::regclass
    UNION ALL SELECT 5, indexrelid FROM pg_index WHERE indrelid = 'public.senses'::regclass
    UNION ALL SELECT 6, 'public.lexemes'::regclass::oid
    UNION ALL SELECT 7, indexrelid FROM pg_index WHERE indrelid = 'public.lexemes'::regclass
), sized AS (
    SELECT prio, oid, sum(pg_relation_size(oid)) OVER (ORDER BY prio, oid) AS running FROM hot
)
SELECT pg_relation_filepath(oid) FROM sized
WHERE running <= $max_mb * 1048576::bigint ORDER BY prio, oid;
SQL
)
[[ -n "$files" ]] || { echo "nothing fits in $max_mb MB" >&2; exit 1; }
count=0; bytes=0
while IFS= read -r f; do
    [[ -f "$f" ]] || { echo "missing file for a relation: $f" >&2; exit 1; }
    for part in "$f" "$f".[0-9]*; do      # relations over 1 GB are split
        [[ -f "$part" ]] || continue
        n=$(cat "$part" | wc -c)          # cat: "wc -c < file" would not read it
        bytes=$((bytes + n))
    done
    count=$((count + 1))
done <<< "$files"
echo "relations=$count mb=$((bytes / 1048576))"
EOF
}

start=$SECONDS
result=$(read_files)
took=$((SECONDS - start))
if (( verbose || took >= 10 )); then
    note "warm_cache: $result seconds=$took"
fi