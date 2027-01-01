#!/usr/bin/env bash
# images.sh -- build the production images on the Mac and ship them to the
# server (PARTITION E1; roadmap 6a, 6d, 6e; decisions E-0.7 6a, 6b, 6e).
#
#   build --site-url URL [--rehearsal]
#       docker build --platform linux/arm64 for backend/Dockerfile.prod and
#       frontend/Dockerfile.prod, tagged nameleaf-backend:<sha12> and
#       nameleaf-frontend:<sha12> (sha12 = `git rev-parse --short=12 HEAD`).
#       The frontend gets SITE_URL as a build arg (it is baked into the
#       pages, D-3b) and the label org.nameleaf.site_url=<URL>.
#       Refuses a dirty tree (the tag must mean that commit) and an empty,
#       non-https or local SITE_URL (localhost, *.localhost, 127.*,
#       0.0.0.0, [::1]).
#       No provenance/SBOM attestations and no per-commit label, so an
#       unchanged service rebuilt from the build cache keeps its image ID and
#       deploy.sh leaves its container alone (6d).
#       --rehearsal: local test builds only. Allows https://localhost and a
#       dirty tree, and tags `rehearsal`; `ship` refuses that tag.
#
#   ship --alias A [--tag T] [--replace-tag]
#       For each image at tag T (default: HEAD's sha12):
#         * refuses a frontend whose site_url label is local (D-3b);
#         * skips it if the server already has the same image under that
#           tag; re-tags on the server if it has it under another nameleaf
#           tag (an unchanged service); refuses if the server's tag holds a
#           different image, unless --replace-tag (E3's SITE_URL rebuild);
#         * otherwise sends only the parts (blobs) that the server's newest
#           image of that name lacks, usually under 1 MB of 1.1 GB. The server
#           adds its own copies of the rest, checks every part's sha256 and
#           loads the result. If there is no earlier image, or any step fails,
#           it says why and sends everything:
#           `docker save | gzip | ssh A 'gunzip | docker load'`;
#         * then checks the server's copy, whichever way it got there.
#       It works in temp folders on both sides (/mnt/data/backups/ship.* on
#       the server) and always removes them; what a lost connection leaves
#       behind goes with the first ship a day later. It touches no container,
#       so it is safe to run before CI finishes.
#       "The same image" = same layer diff IDs and runtime config
#       (lib.sh image_fingerprint): image IDs differ across image stores.
#
# Exit codes: 0 ok; 2 usage, refusal or precondition; other non-zero: a
# failed docker/ssh command (set -e).
#
# Usage (from the repo root, on the Mac):
#   deploy/images.sh build --site-url https://<site>
#   deploy/images.sh ship --alias nameleaf-prod
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "$SCRIPT_DIR/lib.sh"

usage() { die "usage: images.sh build --site-url URL [--rehearsal] | ship --alias A [--tag T] [--replace-tag]"; }

build() {
    local site="" rehearsal=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --site-url) site="${2:-}"; shift 2 ;;
            --rehearsal) rehearsal=1; shift ;;
            *) die "unknown argument: $1" ;;
        esac
    done
    require_arg --site-url "$site"
    site="${site%/}"
    local root tag
    root=$(repo_root)
    if (( rehearsal )); then
        [[ "$site" =~ ^https://[^/[:space:]]+$ ]] || die "SITE_URL must be https://<host> (got '$site')"
        tag="rehearsal"
        note "REHEARSAL build: tag '$tag', SITE_URL $site. These images are never shipped."
    else
        refuse_site_url "$site"
        tree_is_clean || die "the working tree is dirty: commit first, so the tag means that commit"
        tag=$(head_tag)
        valid_tag "$tag"
    fi

    note "building nameleaf-backend:$tag (linux/arm64)"
    docker build --platform linux/arm64 --provenance=false --sbom=false \
        -f "$root/backend/Dockerfile.prod" -t "nameleaf-backend:$tag" "$root/backend"
    note "building nameleaf-frontend:$tag (linux/arm64, SITE_URL=$site)"
    docker build --platform linux/arm64 --provenance=false --sbom=false \
        --build-arg "SITE_URL=$site" --label "$SITE_URL_LABEL=$site" \
        -f "$root/frontend/Dockerfile.prod" -t "nameleaf-frontend:$tag" "$root/frontend"

    local name
    for name in $IMAGES; do
        note "$name:$tag id=$(docker image inspect --format '{{.Id}}' "$name:$tag")"
    done
    if (( ! rehearsal )); then
        echo "Next: deploy/images.sh ship --alias <alias> --tag $tag"
    fi
}

# Runs on the server (bash -s): print "<ref>\t<fingerprint>" for every local
# tag of repository $1.
# shellcheck disable=SC2016  # expanded by the remote shell, not here
SERVER_LIST_TAGS='
set -euo pipefail
repo="$1"; fmt="$2"
for ref in $(docker image ls --format "{{.Repository}}:{{.Tag}}" "$repo"); do
    case "$ref" in *"<none>"*) continue ;; esac
    printf "%s\t%s\n" "$ref" "$(docker image inspect --format "$fmt" "$ref")"
done
'

# --- sending only the missing parts ---------------------------------------------
# `docker save` gives a tar of blobs/sha256/<digest> plus index.json,
# manifest.json and oci-layout.

# On the server: the folder on the data volume that the deploy user owns.
SHIP_ROOT="${NAMELEAF_BACKUP_ROOT:-/mnt/data/backups}"
SHIP_ALIAS="" SHIP_REMOTE="" SHIP_LOCAL=""

ship_cleanup() {
    [[ -z "$SHIP_LOCAL" ]] || rm -rf "$SHIP_LOCAL"
    [[ -z "$SHIP_REMOTE" ]] || remote "$SHIP_ALIAS" rm -rf "$SHIP_REMOTE" < /dev/null \
        || echo "WARNING: could not remove $SHIP_REMOTE on the server; the first ship a day from now will" >&2
    SHIP_LOCAL="" SHIP_REMOTE=""
}

# Server step 1: unpack the newest image of repository $1 under $2, if $3 KB
# are free. Prints the temp folder, then the digests it holds.
# shellcheck disable=SC2016  # expanded by the remote shell, not here
SERVER_UNPACK='
set -euo pipefail
repo="$1"; root="$2"; need="$3"
find "$root" -maxdepth 1 -type d -name "ship.*" -mtime +0 -exec rm -rf {} + >&2
newest=""; base=""
for ref in $(docker image ls --format "{{.Repository}}:{{.Tag}}" "$repo"); do
    case "$ref" in *"<none>"*) continue ;; esac
    created=$(docker image inspect --format "{{.Created}}" "$ref")
    if [[ -z "$base" || "$created" > "$newest" ]]; then newest="$created"; base="$ref"; fi
done
[[ -n "$base" ]] || { echo "no earlier $repo on the server" >&2; exit 1; }
free=$(df -Pk "$root" | awk "NR == 2 { print \$4 }")
if ! [[ "$free" =~ ^[0-9]+$ ]] || (( free < need )); then
    echo "not enough free space in $root on the server" >&2
    exit 1
fi
dir=$(mktemp -d "$root/ship.XXXXXX")
trap "rm -rf \"$dir\"" EXIT
mkdir "$dir/base" "$dir/new"
docker save "$base" | tar -xf - -C "$dir/base"
blobs=$(ls "$dir/base/blobs/sha256")
trap - EXIT
printf "%s\n%s\n" "$dir" "$blobs"
'

# Server step 2: complete the image in $1/new with parts from $1/base, check
# every part, load it.
# shellcheck disable=SC2016  # expanded by the remote shell, not here
SERVER_LOAD='
set -euo pipefail
cd "$1/new"
mkdir -p blobs/sha256
while read -r blob; do
    [[ "$blob" =~ ^[0-9a-f]{64}$ ]] || { echo "bad part name" >&2; exit 1; }
    [[ -f "blobs/sha256/$blob" ]] || mv "$1/base/blobs/sha256/$blob" blobs/sha256/
done < parts.txt
cd blobs/sha256
sha256sum -- * | awk "\$1 != \$2 { print \"part \" \$2 \" is damaged\"; bad = 1 } END { exit bad }" >&2
cd ../..
tar -cf - blobs index.json manifest.json oci-layout | docker load
'

free_kb() { df -Pk "$1" | awk 'NR == 2 { print $4 }'; }

mb() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1000000 }'; }

# ship_parts ALIAS NAME REF: load REF on the server, sending only what it
# lacks. Returns 1 after saying why. It is called as a condition, which turns
# `set -e` off, so every step checks itself.
ship_parts() {
    local alias="$1" name="$2" ref="$3" free total need listing dir sent
    SHIP_LOCAL=$(mktemp -d "${TMPDIR:-/tmp}/nameleaf-ship.XXXXXX") || { note "$ref: no local temp folder"; return 1; }
    free=$(free_kb "$SHIP_LOCAL")
    [[ "$free" =~ ^[0-9]+$ && "$free" -gt 4000000 ]] || { note "$ref: less than 4 GB free on this Mac"; return 1; }
    mkdir "$SHIP_LOCAL/new" || return 1
    docker save "$ref" | tar -xf - -C "$SHIP_LOCAL/new" || { note "$ref: could not unpack the local image"; return 1; }
    [[ -d "$SHIP_LOCAL/new/blobs/sha256" ]] || { note "$ref: unexpected archive layout"; return 1; }
    # sizes: "<bytes> <digest>" per part
    (cd "$SHIP_LOCAL/new/blobs/sha256" && wc -c -- *) | awk '$2 != "total" { print $1, $2 }' > "$SHIP_LOCAL/sizes" \
        || { note "$ref: could not list the local parts"; return 1; }
    awk '{ print $2 }' "$SHIP_LOCAL/sizes" > "$SHIP_LOCAL/new/parts.txt" || return 1
    total=$(awk '{ t += $1 } END { printf "%.0f", t }' "$SHIP_LOCAL/sizes")

    # In KB: room for the unpacked parts, the loaded image and its layers.
    need=$(( total * 6 / 1000 + 1000000 ))
    listing=$(printf '%s' "$SERVER_UNPACK" | remote_script "$alias" "$name" "$SHIP_ROOT" "$need") \
        || { note "$ref: the server could not unpack its newest $name"; return 1; }
    dir="${listing%%$'\n'*}"
    [[ "$dir" =~ ^/[A-Za-z0-9_./-]+/ship\.[A-Za-z0-9]+$ ]] || { note "$ref: unexpected answer from the server"; return 1; }
    SHIP_ALIAS="$alias" SHIP_REMOTE="$dir"
    printf '%s\n' "$listing" > "$SHIP_LOCAL/have"

    awk 'NR == FNR { have[$1] = 1; next } !($2 in have)' "$SHIP_LOCAL/have" "$SHIP_LOCAL/sizes" \
        > "$SHIP_LOCAL/missing" || return 1
    sent=$(awk '{ t += $1 } END { printf "%.0f", t }' "$SHIP_LOCAL/missing")
    { awk '{ print "blobs/sha256/" $2 }' "$SHIP_LOCAL/missing"
      printf '%s\n' index.json manifest.json oci-layout parts.txt; } > "$SHIP_LOCAL/send" || return 1
    # ustar without xattrs keeps macOS metadata out. No gzip: the parts are
    # already compressed.
    COPYFILE_DISABLE=1 tar --format ustar --no-xattrs -cf - -C "$SHIP_LOCAL/new" -T "$SHIP_LOCAL/send" \
        | remote "$alias" tar -xf - -C "$SHIP_REMOTE/new" || { note "$ref: sending the parts failed"; return 1; }
    printf '%s' "$SERVER_LOAD" | remote_script "$alias" "$SHIP_REMOTE" \
        || { note "$ref: the server could not load the parts"; return 1; }
    note "$ref: sent $(mb "$sent") MB of $(mb "$total") MB"
}

server_fingerprint() {  # alias ref
    remote "$1" docker image inspect --format "'$FINGERPRINT_FORMAT'" "$2" < /dev/null
}

ship_one() {  # alias name tag replace
    local alias="$1" name="$2" tag="$3" replace="$4"
    local ref="$name:$tag" local_fp server_list server_fp="" other="" line
    local_fp=$(image_fingerprint "$ref")
    [[ -n "$local_fp" ]] || die "no local image $ref: run deploy/images.sh build first"

    server_list=$(printf '%s' "$SERVER_LIST_TAGS" | remote_script "$alias" "$name" "'$FINGERPRINT_FORMAT'")
    while IFS= read -r line; do
        [[ -n "$line" ]] || continue
        if [[ "${line%%$'\t'*}" == "$ref" ]]; then
            server_fp="${line#*$'\t'}"
        elif [[ -z "$other" && "${line#*$'\t'}" == "$local_fp" ]]; then
            other="${line%%$'\t'*}"
        fi
    done <<< "$server_list"

    if [[ -n "$server_fp" ]]; then
        if [[ "$server_fp" == "$local_fp" ]]; then
            note "$ref: already on the server, skipped"
            return 0
        fi
        (( replace )) || die "the server's $ref is a different image. Re-run with --replace-tag only if that is intended (e.g. a SITE_URL rebuild, E3)"
        note "$ref: replacing the server's different image under this tag (--replace-tag)"
    elif [[ -n "$other" ]]; then
        note "$ref: the server has the same image as $other; tagging, no transfer"
        remote "$alias" docker tag "$other" "$ref"
        return 0
    fi

    local before="$server_fp" sent=0
    if [[ -z "$server_list" ]]; then
        note "$ref: the server has no earlier $name"
    else
        note "$ref: sending the parts the server lacks"
        if ship_parts "$alias" "$name" "$ref"; then sent=1; fi
    fi
    ship_cleanup
    server_fp=$(server_fingerprint "$alias" "$ref" 2>/dev/null) || server_fp=""
    if [[ "$server_fp" == "$local_fp" ]]; then
        note "$ref: loaded and verified"
        return 0
    fi
    (( ! sent )) || note "$ref: the loaded image does not match the local one"
    # A wrong image must not stay under this tag, even if the next step fails.
    if [[ -n "$server_fp" && "$server_fp" != "$before" ]]; then
        remote "$alias" docker image rm "$ref" < /dev/null \
            || echo "WARNING: could not untag the wrong image $ref on the server" >&2
    fi

    note "$ref: sending the whole image instead (docker save | gzip | ssh | docker load)"
    docker save "$ref" | gzip | ssh -o BatchMode=yes "$alias" 'gunzip | docker load'
    server_fp=$(server_fingerprint "$alias" "$ref")
    [[ "$server_fp" == "$local_fp" ]] || die "$ref on the server does not match the local image after loading"
    note "$ref: loaded and verified"
}

ship() {
    local alias="" tag="" replace=0
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --alias) alias="${2:-}"; shift 2 ;;
            --tag) tag="${2:-}"; shift 2 ;;
            --replace-tag) replace=1; shift ;;
            *) die "unknown argument: $1" ;;
        esac
    done
    require_arg --alias "$alias"
    valid_alias "$alias"
    [[ -n "$tag" ]] || tag=$(head_tag)
    valid_tag "$tag"   # also refuses `rehearsal`

    local label
    label=$(docker image inspect --format "$SITE_URL_FORMAT" "nameleaf-frontend:$tag" 2>/dev/null) \
        || die "no local image nameleaf-frontend:$tag: run deploy/images.sh build first"
    [[ "$label" != "<no value>" ]] || label=""
    refuse_site_url "$label"
    note "shipping tag $tag to $alias (frontend SITE_URL $label)"

    check_reachable "$alias"
    trap ship_cleanup EXIT
    trap 'exit 130' INT TERM HUP
    local name
    for name in $IMAGES; do
        ship_one "$alias" "$name" "$tag" "$replace"
    done
    echo "Next: deploy/deploy.sh deploy $alias --base-url <url>   (bootstrap on the first publish)"
}

case "${1:-}" in
    build) shift; build "$@" ;;
    ship) shift; ship "$@" ;;
    *) usage ;;
esac
