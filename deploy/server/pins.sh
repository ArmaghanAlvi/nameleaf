#!/usr/bin/env bash
# pins.sh -- read or replace the pinned meanings in the CURRENT database. Run
# over SSH by `make pins` and by the admin page (scripts/server-ops.sh pins).
#
#   pins.sh list
#       Read-only. One line per pin, by sense id, tab-separated:
#       sense id, rank, md5, word, definition (shortened).
#   pins.sh apply --count N < LIST
#       Make the live pins equal LIST: N lines of sense id, rank, md5.
#
# The md5 covers the meaning's own word and definition, so a pin can't land on
# a different meaning if the two databases ever disagree about an id.
#
# apply:
#   1. Checks every line, and that there are exactly N. A list cut off on the
#      way is refused, not read as "remove the rest".
#   2. Takes /srv/nameleaf/publish.lock (publishes, backups, warm_cache.sh).
#      It waits up to 30 s, because warm_cache.sh holds it briefly every ten
#      minutes.
#   3. In ONE transaction: names every id that is missing or has another md5
#      and stops, or else unpins what isn't listed and sets the rest.
#
# Writes only pinned_rank and updated_at in sense_admin_overrides. Hidden
# meanings and text overrides travel with a publish, never with this.
#
# Exit codes: 0 ok; 2 usage, refusal or precondition; 4 the database refused,
# and nothing was changed; other non-zero: a failed command (set -e).
#
# Rehearsed on the Mac by scripts/rehearse_pins.sh.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

usage() { die "usage: pins.sh list | apply --count N"; }

cmd="${1:-}"
count=""
case "$cmd" in
    list) [[ $# -eq 1 ]] || usage ;;
    apply)
        [[ $# -eq 3 && "$2" == "--count" ]] || usage
        count="$3"
        [[ "$count" =~ ^(0|[1-9][0-9]{0,4})$ ]] || die "--count must be a whole number (got '$count')"
        ;;
    *) usage ;;
esac

# The list, checked before anything else. Only digits and hex get through, so
# the values need no quoting in the SQL below.
values="" ids=" " n=0
if [[ "$cmd" == apply ]]; then
    line_re=$'^([1-9][0-9]{0,8})\t([1-9][0-9]{0,3})\t([0-9a-f]{32})$'
    while IFS= read -r line || [[ -n "$line" ]]; do
        [[ "$line" =~ $line_re ]] || die "line $((n + 1)) of the pin list is malformed; nothing was changed"
        id="${BASH_REMATCH[1]}"
        case "$ids" in *" $id "*) die "sense $id is in the pin list twice; nothing was changed" ;; esac
        ids="$ids$id "
        values="$values, ($id, ${BASH_REMATCH[2]}, '${BASH_REMATCH[3]}')"
        n=$((n + 1))
    done
    (( n == count )) || die "expected $count pins but received $n; nothing was changed"
fi

db=$(db_from_url "$(env_value DATABASE_URL)")
[[ "$db" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || die "DATABASE_URL in the server env file has no valid database name"
user=$(env_value POSTGRES_USER)
[[ -n "$user" ]] || die "POSTGRES_USER is not set in the server env file"

if [[ "$cmd" == apply ]]; then
    exec 9>"$PUBLISH_LOCK"
    flock -w 30 9 || die "a publish or backup is running ($PUBLISH_LOCK is held); nothing was changed. Try again when it finishes"
fi

cid=$(compose ps -q db)
[[ -n "$cid" ]] || die "no running db container (nameleaf-compose ps -q db is empty)"

in_db() {  # PGOPTIONS; SQL on stdin
    docker exec -i -e PGOPTIONS="$1" "$cid" \
        psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d "$db" -tA
}

# Keep the md5 and the shortening identical to MAC_PINS_SQL in
# scripts/server-ops.sh.
if [[ "$cmd" == list ]]; then
    in_db '-c default_transaction_read_only=on -c lock_timeout=30s' << 'SQL'
SELECT concat_ws(E'\t', o.sense_id, o.pinned_rank,
                 md5(l.lemma || E'\x1f' || s.definition),
                 regexp_replace(l.lemma, '\s+', ' ', 'g'),
                 left(regexp_replace(s.definition, '\s+', ' ', 'g'), 90))
  FROM sense_admin_overrides o
  JOIN senses s ON s.id = o.sense_id
  JOIN lexemes l ON l.id = s.lexeme_id
 WHERE o.pinned_rank IS NOT NULL
 ORDER BY o.sense_id;
SQL
    exit 0
fi

# Explicit BEGIN and COMMIT, not psql --single-transaction: that commits
# whatever arrived if its input is cut off.
{
    cat << 'SQL'
BEGIN;
CREATE TEMP TABLE wanted (sense_id int PRIMARY KEY, pinned_rank int NOT NULL, md5 text NOT NULL)
    ON COMMIT DROP;
SQL
    [[ -z "$values" ]] || printf 'INSERT INTO wanted VALUES %s;\n' "${values#, }"
    cat << 'SQL'
DO $$
DECLARE bad text;
BEGIN
    SELECT string_agg(format('sense %s %s', w.sense_id,
                             CASE WHEN s.id IS NULL THEN 'does not exist'
                                  ELSE 'has a different word or definition' END),
                      ', ' ORDER BY w.sense_id)
      INTO bad
      FROM wanted w
      LEFT JOIN senses s ON s.id = w.sense_id
      LEFT JOIN lexemes l ON l.id = s.lexeme_id
     WHERE s.id IS NULL
        OR md5(l.lemma || E'\x1f' || s.definition) IS DISTINCT FROM w.md5;
    IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'in the live database, %', bad;
    END IF;
END $$;
UPDATE sense_admin_overrides o
   SET pinned_rank = NULL, updated_at = now()
 WHERE o.pinned_rank IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM wanted w WHERE w.sense_id = o.sense_id);
INSERT INTO sense_admin_overrides AS o (sense_id, pinned_rank)
SELECT sense_id, pinned_rank FROM wanted
ON CONFLICT (sense_id) DO UPDATE
   SET pinned_rank = EXCLUDED.pinned_rank, updated_at = now()
 WHERE o.pinned_rank IS DISTINCT FROM EXCLUDED.pinned_rank;
COMMIT;
SQL
} | in_db '-c lock_timeout=30s' > /dev/null || {
    echo "ERROR: the database refused the pins; nothing was changed" >&2
    exit 4
}
note "the live pins are now the $count listed"
