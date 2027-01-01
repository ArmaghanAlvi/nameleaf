"""Search timing (B-2.5, B-1.4): sequential searches, wall time each.

    make timing WORDS=brave,light [WIDTH=1 DEPTH=1]
    python3 scripts/e2_timing.py --base-url https://<site> --words brave,light

Looks up one English sense per word, reads the language list, then runs one
search per word, one after another (never concurrent), and prints a row per
search plus the median. Read-only on the server: X-NameLeaf-No-Count keeps
these searches out of the meaning counts. Stdlib only. TLS certificates are verified (on macOS,
set SSL_CERT_FILE=/etc/ssl/cert.pem; make timing does). `cache` is the
X-Result-Cache response header, or "-" when the server sends none.
"""
import argparse
import json
import statistics
import time
import urllib.error
import urllib.parse
import urllib.request

SEARCH_HEADERS = {"Content-Type": "application/json", "X-NameLeaf-No-Count": "1"}


def call(base, path, body=None, timeout=400):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data,
                                 headers=SEARCH_HEADERS if body else {})
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            text = r.read()
            return r.status, time.perf_counter() - t0, text, r.headers
    except urllib.error.HTTPError as e:
        return e.code, time.perf_counter() - t0, e.read(), e.headers


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base-url", required=True)
    ap.add_argument("--label", default="timing")
    ap.add_argument("--words", default="brave,light,storm")
    ap.add_argument("--width", type=int, default=1)
    ap.add_argument("--depth", type=int, default=1)
    args = ap.parse_args()
    base = args.base_url.rstrip("/")

    status, _, text, _ = call(base, "/api/languages", timeout=60)
    if status != 200:
        raise SystemExit(f"/api/languages returned {status}")
    codes = [lang["code"] for lang in json.loads(text)]
    times = []
    print(f"label={args.label} width={args.width} depth={args.depth} languages={len(codes)}")
    for word in args.words.split(","):
        q = urllib.parse.urlencode({"query": word, "languageCode": "en", "limit": "1"})
        status, _, text, _ = call(base, f"/api/senses/lookup?{q}", timeout=60)
        if status != 200 or not json.loads(text).get("options"):
            print(f"{word}: lookup returned {status}; skipped")
            continue
        sid = json.loads(text)["options"][0]["senseId"]
        body = {"selectedSenseIds": [sid], "queryText": "", "expansionCount": args.width,
                "width": args.width, "depth": args.depth, "languageCodes": codes,
                "minLength": 0, "maxLength": 30}
        status, secs, text, headers = call(base, "/api/explore-v2", body)
        print(f"{args.label}\t{word}\tsense={sid}\tstatus={status}\tseconds={secs:.1f}\t"
              f"cache={headers.get('X-Result-Cache', '-')}\tbytes={len(text)}")
        if status == 200:
            times.append(secs)
    if times:
        print(f"{args.label}\tmedian={statistics.median(times):.1f}s\tn={len(times)}")


if __name__ == "__main__":
    main()