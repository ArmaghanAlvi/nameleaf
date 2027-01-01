# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Safety rules (read first — these override convenience)

1. **Database changes need confirmation.** Never make irreversible changes to the database without first explaining the change and waiting for confirmation. This includes `DROP`, `TRUNCATE`, unscoped `DELETE`/`UPDATE`, `alembic downgrade`, destructive migrations, `pg_restore` into an existing database, `docker compose down -v`, and `docker volume rm`. Long-running maintenance (`VACUUM FULL`, `REINDEX`, large backfills) also needs confirmation. Prefix any potentially long `psql` statement with `SET lock_timeout = '30s';` so a blocked statement fails fast instead of hanging silently.
2. **Production is unreachable from this machine, by design.** This machine only ever talks to the local Docker database. Never write a non-localhost database URL or production hostname into any file, script default, config, or command. Never ask for production credentials, SSH to a server, or run deploy/publish steps against a server. If a task appears to require production access, stop: that step belongs to the user. **One exception:** when a ticket says so, Claude Code may run read-only HTTPS checks against the public site. SSH, deploys and every server change stay the user's, and the site's URL is never written into scripts or config. **Sending pins is the user's action too:** they start `make admin` and press Save. Claude Code never runs `make admin`, `make pins` or `server-ops.sh pins` against a server, and never sets `NAMELEAF_SEND_PINS` outside tests that fake the command.
3. **Secrets stay unread.** Do not read `backend/.env` or `frontend/.env*.local`; use `backend/.env.example` for variable names. Never print, log, or commit secrets. Every new setting gets a placeholder line in `.env.example`.
4. **Guardrails mean stop.** If a hook or permission rule blocks a command, do not look for an equivalent command that achieves the same effect. Stop, say what was blocked, and ask.
5. **Git is the user's.** Never stage, commit, push, pull, merge, rebase, or otherwise write to git history (`git add`, `git commit`, `git rm`, `git mv`, `git push`, …), not even on a task branch, and never discard uncommitted work (`git restore`, `git checkout -- <path>`, `git clean`, `git reset --hard`). Make changes in the working tree only, and keep a running list of the files you changed so the user can commit them. Read-only git commands (`status`, `diff`, `log`, `ls-files`, `check-ignore`) are fine. The guard hook (`.claude/hooks/guard.py`) enforces this.
6. **Zero-review constraint.** No solution may require the user to manually review, label, or edit data (imports, embeddings, publish builds). Data changes are produced by scripts from the master database, reproducibly.
7. **No unrequested paid API calls.** Nothing you run should trigger live Gemini calls unless the task explicitly says so (see "Query-time LLM trickle" below).

## What this is

NameLeaf (nameleaf.app) is the public product name (Findings D-0.2). Code, config, tests, user-facing strings and internal identifiers use NameLeaf / `nameleaf` (compose project, images, roles `nameleaf_admin` / `nameleaf_app`, `NAMELEAF_*_PASSWORD`). `name_generator`-style identifiers are permanent (the `name-generator` folder, `name_generator_db`, databases `name_generator*`). Records keep the earlier names NameForge / Namecraft / `nameforge`: git history, Findings logs and past entries, the roadmap's Stages, committed run outputs, and files from past runs such as `nameforge_build_20261015/` and `nameforge_master_20261004.dump` (Findings D-0.4, D-1a.2). The pre-rename `nameforge_*` containers, networks, volumes and images were removed on 2026-10-18 (D-2.6); the rehearsal copy is `nameleaf_pgdata` / `name_generator_20261018` under the nameleaf roles. A semantic name generator: users search by *meaning*, and the backend traverses a multilingual wordnet-style graph (synonyms, translations, sense relations) to surface names/words related to that meaning across ~21 languages, ranked and grouped by hop distance from the queried sense.

- `backend/` — FastAPI + SQLAlchemy + Postgres/pgvector. The real engine: sense graph traversal, root selection, vector search, data import pipeline.
- `frontend/` — Next.js 16 (App Router) + React 19 + Tailwind 4. Thin client over the backend API.

The site has been live at https://nameleaf.app since 2026-12-30. `notes/operations.md` (local only) is the guide to running it; see also "Publishing work" below.

## Commands

### Make targets

`make help` lists them. They are thin wrappers; the logic is in `scripts/` and `deploy/`.

- **Claude Code may run:** `make help`, `dev`, `test`, `check` (tests, then frontend lint and build) and `snapshot [LABEL=name]`.
- **The user's only:** `make deploy`, `status`, `logs SERVICE=`, `rollback`, `recreate SERVICE=caddy|backend|frontend`, `timing WORDS=a,b [WIDTH= DEPTH=]`, `pins` and `admin`. They reach the server or the live site through `scripts/server-ops.sh`, with `SITE_URL`, `ALIAS` and `SSH_KEY` from `local.mk` (repo root, gitignored; template: `local.mk.example`). Never read those values into another file.

### Backend

```bash
# from repo root, backend venv already exists at backend/.venv
source backend/.venv/bin/activate

# run the API (from backend/)
cd backend && uvicorn app.main:app --reload

# run the whole test suite (from repo root — pytest.ini lives here)
python -m pytest

# run a single test file / test
python -m pytest backend/tests/test_sense_display.py
python -m pytest backend/tests/test_sense_display.py::test_single_gloss_is_used_verbatim

# migrations (from backend/, where alembic.ini lives)
cd backend && alembic upgrade head
cd backend && alembic revision --autogenerate -m "..."
```

Tests use an in-memory SQLite DB (`backend/tests/conftest.py`), not Postgres — no running DB needed to run `pytest`. Run `pytest` before every commit.

### Database

```bash
docker-compose up -d   # pgvector/pgvector:pg17, exposed on localhost:5433
```

`backend/.env` (see `backend/.env.example`) sets `DATABASE_URL` (`postgresql+psycopg://...`). `backend/app/config.py` loads it via pydantic-settings. The local database is the **master**: ~21 GB, the source of truth for all reference data. Treat it accordingly (Safety rule 1).

For one-off SQL, use this pattern (long statements get a lock timeout):

```bash
docker exec -i name_generator_db psql -U postgres -d name_generator -c "
SET lock_timeout = '30s';
<statement>;"
```

### Frontend

```bash
cd frontend
npm run dev     # http://localhost:3000
npm run build
npm run lint
```

`npm run lint` and `npm run build` must pass before committing frontend changes.

### Production stack (rehearsal only on this machine)

`docker-compose.prod.yml` + `deploy/Caddyfile` + `.env.production` (template: `.env.production.example`). Always pass `-f docker-compose.prod.yml --env-file .env.production`: without `-f`, compose targets the dev stack, whose volume is the master database. Tear down rehearsal volumes by explicit name (`nameleaf_*`; the rehearsal copy is `nameleaf_pgdata` / `name_generator_20261018`), never with `down -v`. Running this stack and creating `.env.production` are the user's steps.

The guard hook at `.claude/hooks/guard.py` enforces the destructive-command, secret-file, git-write and server-access rules; its tests are `backend/tests/test_claude_guard.py`. It is a backstop, not the defense:
- `make` runs only with `help`, `dev`, `test`, `check` or `snapshot` (plus `LABEL=`, `-s`, `-n`). Every other target, `-f`, `-C` and other variables are blocked.
- Reading or linting `deploy/deploy.sh` and `scripts/server-ops.sh` is allowed (`cat`, `grep`, `sed -n`, `shellcheck`, `bash -n`, read-only git). Running them is blocked, as are `deploy/images.sh ship` and `--alias` with `smoke.py`, `load_probe.py` or `vector_parity.sh`.
- Git writes are blocked behind any global option (`git --no-pager commit`), as are `git filter-branch`, `git update-ref` and `git tag -d`.
- A command it can't parse is blocked only if it calls `make` or one of those scripts.

### Deploy tooling (`deploy/`)

**The user runs these scripts**, usually through `make`; Claude Code never runs them against a server. `notes/operations.md` covers everyday use; `deploy/README.md` has the script reference, new-server setup and what remains unverified.
- `server/setup.sh`: hardening and setup, run on the server as root.
- `images.sh`: build `linux/arm64` images tagged with the git short SHA, then ship them over SSH. It sends only the image parts the server lacks, checks every part's sha256 there, and falls back to the whole image (about 1.1 GB) if any step fails. `make deploy` ships before CI finishes; nothing is activated until CI is green.
- `deploy.sh`: bootstrap, deploy, rollback, status.
- `smoke.py` and `load_probe.py`: 7a and 7b.
- `vector_parity.sh`: embeds inside an image with `--network none`.
- `server/release.sh`: `deploy.sh`'s server half (activate, rollback, prune, status). It never recreates an existing `db` or `caddy`.
- `server/backup_live.sh`: the nightly `live` dump (cron, 03:17 UTC; local and Backblaze B2).
- `server/restore_live_test.sh`: restores a `live` dump into a scratch database.
- `server/restore_live.sh`: replaces the `live` tables in the current database with a dump, in one transaction, after saving the old rows. `scripts/rehearse_restore_live.sh` rehearses it, and overlapping picks, in a throwaway Postgres 17 container it creates itself. Not yet run on the server.
- `server/pins.sh`: lists or replaces the pinned meanings in the current database, in one transaction. It refuses the whole list if any id or md5 doesn't match, and writes only `pinned_rank` and `updated_at`. Called by `make pins` and by the admin page's Save (`app/admin/pin_sync.py`, on only under `make admin`). Hidden meanings and text overrides still need a publish. `scripts/rehearse_pins.sh` rehearses it in a throwaway Postgres 17 container.
- `server/warm_cache.sh`: keeps the search index in memory (cron, after a reboot and every 10 minutes). Without it, a new search takes over a minute.

Arguments:
- Every remote-facing script takes an **SSH alias** as a required argument (`nameleaf-prod`, or `nameleaf-prod-admin` for setup) and refuses hostnames and IPs.
- Smoke and load take a **base URL**.
- No committed script or config holds a server hostname, IP or the site's URL (`local.mk` does, and is gitignored).

On the server, compose runs only through `nameleaf-compose` (`deploy/server/compose.sh`). It adds `deploy/compose.server.yml`, whose `build: !reset` means the server never builds, and the tooling's `IMAGE_TAG`. Tests: `backend/tests/test_deploy_scripts.py` and `test_deploy_smoke_load.py`, plus `test_makefile.py`, with every external binary faked; the guard blocks running the server-facing scripts, so these tests are how they are exercised.

### Publish build (`backend/scripts/publish/`, C4; first run in C5)

Mechanism: each publish restores a slimmed reference dump of schema `public` into a **new** database (`name_generator_<stamp>`) in the same Postgres instance, creates `live` (empty on the first publish, otherwise carried from the current database with no writes in flight), switches the backend's `DATABASE_URL` and restarts it, and keeps the previous database for one cycle as the rollback. `live` and `public` share a database because the dropdown joins them.
- `build_reference.sh`: master is only read (a `pg_dump`, `psql` with `default_transaction_read_only=on`) and must be quiet. It slims by projection in a throwaway container and verifies counts plus synonyms and embeddings digests against master. The build manifest, not C1's counts, is the reference.
- `roles.sql` (once per cluster) and `grants.sql` (each database): `nameleaf_admin` owns every restored object; `nameleaf_app` (the backend's role) gets read-only `public` plus `SELECT`/`INSERT`/`UPDATE` on `live`. Passwords come from the environment via `\getenv`, never the repo.
- `restore_reference.sh`, `check_restore.sh`, `check_roles.sql`: restore, `ANALYZE`, `live`, grants, then checks.
- Every write-side script requires explicit targets and refuses master's container, port and database before running anything. All Postgres clients run inside Postgres 17 containers (`docker exec -e PGOPTIONS=…`), never the host's. `backend/scripts/publish/README.md` has the commands and what remains unverified.

C5 ran it end to end on the Mac. A restored copy has master's data (counts and digests equal) but a rebuilt HNSW graph, so filtered vector results shift on every publish (Findings C-5.10). The publish gate is therefore: `check_restore` PASS, `roots` byte-identical to master's capture taken just before the build, and `recall_check.sh compare` (ANN vs exact recall, C6) within C7's thresholds: an overall recall drop of at most 0.02 on `ann15` and `ann150`, and at most 0.07 on `ann1` (Findings C-7.2). Run `ANALYZE` before gates on any database not restored by `restore_reference.sh`. Operators reach the production database from the host only through a temporary loopback proxy on the internal `data` network, removed afterwards (C-5.8). The step-by-step sequence is `notes/publish-runbook.md` (local only).

## Architecture

### Configuration

All settings live in `app/config.py` (`Settings`, pydantic-settings, loaded from the environment and `backend/.env`). `APP_ENV` (`local` by default, or `production`) derives the security defaults: production turns API docs off, ignores `includeHidden`, enables rate limiting, turns on search limits and admission control, leaves usage-statistics writes off, and fences the query-time LLM (unless `ALLOW_QUERY_TIME_LLM_IN_PRODUCTION=1`). Each can be overridden explicitly (`EXPOSE_API_DOCS`, `ALLOW_INCLUDE_HIDDEN`, `RATE_LIMIT_ENABLED`, `SEARCH_LIMITS_ENABLED`, `SEARCH_ADMISSION_ENABLED`, `RANKING_STATS_WRITE`).

`RANKING_STATS_WRITE` (C2): on locally, off in production unless the env file sets it to 1. `POST /explore-v2` is the only writer of the usage-statistics tables.
- The route counts a pick in `_count_pick`, once, after a successful response (cached, admitted or direct), in its own short session. A failed count is logged by error type only and never fails the search. Failed and timed-out searches, ids not in `senses`, and requests with `X-NameLeaf-No-Count: 1` (our own test scripts) aren't counted. Only `selectedSenseIds[0]` counts.
- One visitor's repeat picks of a meaning count once per `RANKING_STATS_REPEAT_HOURS` (default 24; 0 counts every search): `app/pick_dedupe.py`, in memory, keyed hashes only, an IPv6 /64 is one visitor. Above 24 hours the privacy page is wrong.
- Only totals are stored (`sense_selection_stats`). Nothing writes `sense_selection_events` any more, because it held the typed word.
- Direct calls to the route count nothing (`http` is `None`). The call stays on the module-global `record_sense_selection`, which the eval harnesses also patch to a no-op (`harness_patch_check.py`).

Exception: `ROOT_LLM_*` stay in `services/root_llm.py`, because the harness fence depends on that module's globals.

The app is built by `create_app(settings)` in `app/main.py`; tests build production-configured apps with it. `GET /health` is liveness. `GET /ready` returns 200 only when the database answers and the startup pre-warm succeeded or was skipped (`PREWARM_ON_STARTUP=0`). A failed pre-warm is retried in the background with backoff, and `/ready` flips to 200 when a retry succeeds.

**Search limits and admission (`app/search_admission.py`, B5).** Both are off locally (settings unset), so the request path is exactly the pre-B5 code. In production:
- `SEARCH_MAX_WIDTH=3` and `SEARCH_MAX_DEPTH=3` (raise width to 5 as a settings change only). Width means *effective* width: `width`, or `expansionCount` when `width` is absent.
- `SEARCH_CONCURRENCY=2` searches run at once, at most `SEARCH_LARGE_CONCURRENCY=1` of them large (width × depth ≥ `SEARCH_LARGE_THRESHOLD=4`). The large lane must stay strictly smaller than the total, so a large search never blocks a normal one.
- Normal searches queue FIFO, up to `SEARCH_QUEUE_SIZE=4` waiting for up to `SEARCH_QUEUE_WAIT_SECONDS=30`. A second large search gets an immediate 503; there is no large-search queue.
- `SEARCH_TIMEOUT_SECONDS=300` is measured from admission, so queue time counts.

Order in `POST /explore-v2`: validate limits (422) → result cache, if enabled → admission (503) → search → attach name cards → commit → count the pick (if `RANKING_STATS_WRITE`). No statistics lock is held while searching.

Keep-the-slot: the engine can't be cancelled, so a timed-out search returns 504 but keeps running. Its slot (and large permit) is released by the search thread when it finishes, never by the request. An admitted search runs in its own session, bound to the request session's engine (so test overrides apply), and an abandoned search rolls back instead of committing. That guarantee needs the query-time LLM fenced, as it is in production, because the trickle commits mid-search; `create_app` warns if admission is on while the trickle is live.

Error body for the 422 (limits), 503 (busy) and 504 (timeout) responses: `{"detail": {"code": str, "message": str, "retryAfter": int}}`, with `retryAfter` and a `Retry-After` header on 503 only. Codes: `search_limit_exceeded`, `search_queue_full`, `search_queue_timeout`, `large_search_busy`, `search_timeout`. FastAPI's own schema-validation 422 keeps `detail` as a list. `message` is written for the user; the frontend shows it as-is.

`GET /search-limits` returns `{maxWidth, maxDepth, largeThreshold, limitsEnforced, admissionEnforced}` (no database). It is the UI's single source for slider maxima and the large-search note.

**Result cache (`app/result_cache.py`).** `RESULT_CACHE_ENABLED` is off by default everywhere, production included; off is exactly the uncached path.
- When on, `POST /explore-v2` keeps finished response JSON (name cards included) compressed in memory, up to `RESULT_CACHE_MAX_MB=64`, least recently used out first. A backend restart clears it, and that is the only invalidation: every publish and every backend deploy restarts it.
- Lookup sits after limit validation and before admission, so a hit takes no slot. Hits still count towards the rate limit.
- Identical searches at once run once. The waiting ones (at most 16 in total; more get 503 `search_queue_full`) share the outcome, success or failure. Failures are never stored. A 504 doesn't end the search, so its result is still saved.
- Responses carry `X-Result-Cache: hit|miss`; errors, and everything while the cache is off, carry no header.
- Every new `ExploreV2Request` field must go in `KEY_FIELDS`, or in `NOT_IN_KEY` with a reason (`tests/test_result_cache.py` enforces it).
- Direct calls to the route (the eval harnesses) bypass the cache. For load tests, leave it off or restart the backend first.
- Never log words, sense ids or keys. If the query-time LLM is ever enabled in production, the cache needs an invalidation design first.

Rate limiting (`app/middleware/rate_limit.py`) is in-process, assumes one worker, and is off locally so gate captures aren't throttled.

Error reports go to Sentry only when `SENTRY_DSN` is set. The normal "busy" 503s (`search_queue_full`, `search_queue_timeout`, `large_search_busy`) are not sent, local variables are never included (they hold visitors' IP addresses), and `app/observability.py` scrubs `key=` values, because `root_llm.py` sends the Gemini key in the URL.

The browser always calls a relative `/api`: locally through Next's dev proxy to `127.0.0.1:8000`, in production through Caddy. Caddy also redirects `WWW_ADDRESS` (default `www.localhost`) to `SITE_ADDRESS`; it must never be empty, or Caddy rejects the whole Caddyfile.

### Domain model (`backend/app/models/`)

Two model files, split by role:
- `generated_name.py` — `Language`, `GeneratedName`, `NamePart`, `GenerationFlavorModel`: the curated/generated-name side.
- `semantic.py` — the sense graph: `Source`, `Lexeme`/`Word`, `Sense`, `WordSense`, `Concept`, `SenseRelation`, `SenseEmbedding` (pgvector), `SenseSynset`/ILI bridge rows, `SenseTranslation`, `RootLlmAttempt`, plus the stats/event tables. This is the larger, load-bearing schema. **Any schema change here is a stop-and-ask.**

Two Postgres schemas (C2; migration `a7c3e91f0b52`, applied to master in C3): `public` holds reference data and is replaced wholesale on each publish; `live` holds live-traffic data and is never touched by publishing. The four usage tables (`SenseSelectionStat`, `SenseSelectionEvent`, `WordSearchStat`, `WordSearchEvent`) declare `schema="live"`; `RootLlmAttempt` stays in `public` (Findings A-0.1). There are no database foreign keys from `live` into `public` (a publish would break them); the ORM relationships use explicit `foreign()` join conditions, and readers must tolerate a statistics row whose sense no longer exists. SQLite tests map `live` to the default schema with `schema_translate_map={"live": None}` on every test engine.

Large columns the publish build slims (C4): `lexemes.raw_entry` and `senses.raw_sense` (full import JSON, ~3.9 GB) and `sense_embeddings.embedded_text`. **Projection rule: request-path code may read only the `_EMBEDDABLE_SYNONYM_KEYS` keys (`"synonyms"`) of `raw_sense` and `raw_entry`; the publish build drops everything else** and empties `embedded_text`. The only request-path readers are `_kaikki_sense_level_synonyms` / `_kaikki_entry_level_synonyms` in `services/sense_embeddings.py` (via `build_query_text_from_selected_senses` → `collect_synonyms_for_embedding`). `tests/test_raw_columns_guard.py` fails if any other `app/` module mentions these columns; a new reader would silently get empty data in production.

### Request flow

`app/api/routes/*` are thin — they call into `app/services/*`, which holds essentially all logic:

- `POST /generate` → `services/generated_names.py` — simple curated-name search.
- `POST /explore-v2` → the core semantic engine, branching on whether `languageCodes` is present:
  - **Legacy single-tree path** (no `languageCodes`) → `services/multi_hop_expansion.py`. Explicitly commented as "BYTE-IDENTICAL, guarded by `diff_reference.py`" — do not change its output shape casually.
  - **Parallel multilingual path** (`languageCodes` present) → `services/parallel_expansion.py`, which builds one traversal tree per requested language, then interleaves them (root band first, then round-robin) for display.
- `GET /languages` → `services/language_directory.py` (rewritten in Phase C for performance — see below).
- `GET /senses/lookup` → accepts `includeHidden`; production must not honor it (Stage 3c).
- `GET /health` → `routes/health.py`; the production health check.

### Tables written by live traffic

Ordinary searches write `live.sense_selection_stats` (when `RANKING_STATS_WRITE` is on). Nothing writes `live.sense_selection_events`; the table stays because dropping it needs a migration. `live.word_search_stats` / `live.word_search_events` have writers and readers in `services/word_search_stats.py` but no callers. These tables form the "live" data zone that publishing never replaces (Stage 2).

**Rule: usage statistics shape the sense dropdown only; search results never read them** (C2, cache plan Part A). The dropdown (`services/sense_lookup.py` → `dropdown_ranker.py`) orders meanings by selection count. The results path (`vector_sense_search`, `sense_reranker`, the expansion and root-selection modules, green cards) must not reference the statistics tables; `tests/test_results_never_read_statistics.py` enforces this by grep. One harness input still reads statistics: `capture_engine_reference.py`'s `most_used_sense_id` picks each probe word's root sense from them, so pass `--reuse-from` to pin root ids whenever comparing captures across databases.

### Query-time LLM trickle

With `ROOT_LLM_QUERY_TIME=1` (the local default), root selection can call Gemini at request time. The trickle writes to **reference** tables: `root_llm_attempts` (a resolve-once ledger that root selection *reads* at query time) and `sense_translations` (rows under source `llm-root`). Consequences:
- Every harness or probe in `scripts/eval/` and `scripts/prune/` that can reach `parallel_expand()` must fence the trickle. `tests/test_llm_fence.py` enforces this by grep, with a reasoned exemption list. New scripts follow the same rule; scripts that talk to a separately running server can't fence and go on the exemption list with a reason.
- In production the trickle is **off** (`ROOT_LLM_QUERY_TIME=0`, no key present), because its writes would land in tables that publishing replaces. Re-enabling it in production needs its own design; don't treat it as a flag flip.

### Root selection: the multilingual entry point

Before a language's tree can be expanded, it needs a *root* — the equivalent word in that language for the queried English sense. This is its own subsystem, `services/root_selection.py`, described in full in `notes/MULTILINGUAL_EXPANSION_MODEL.md`. It's a six-rung provenance ladder spanning two files, evaluated in this order:

```
corroborated → primary → ili → llm → pivoted_root → fallback (vector NN)
```

Five rungs are assigned in `root_selection.py`: corroborated, primary, ili, llm (reads persisted LLM links only), and the vector fallback, which is exposed separately as `vector_fallback_root`. `pivoted_root` is assigned by `_pivot_root_rescue` in `services/parallel_expansion.py`, which calls root selection with `include_vector_fallback=False`, so the rescue runs after llm and before fallback for pivot-eligible languages. Corroborated and primary share one evidence source (translation links), which is why there are six rungs but five sources below.

Each rung is a different evidence source (translation link, shared interlingual index, LLM-proposed + DB-validated translation, a pivot through Russian, or embedding nearest-neighbor as last resort). Fallback-rung roots are the least trustworthy — a wrong root poisons its entire tree — and are marked with their rung in the API response (`rootRung`) so a bad root is diagnosable from the output. Per-language-pair similarity floors for the fallback and pivot-rescue rungs are hardcoded calibration constants at the top of `root_selection.py`, derived from `scripts/eval/root_link_calibration.py` — don't hand-tune them without re-running that calibration.

**Naming gotcha:** "root" is overloaded. `root_selection.py` / `RootLlmAttempt` / `rootRung` refer to this per-language tree-root concept. A now-deleted "pink-card" `Root`/`RootMeaning` model family (a different, unrelated feature) was fully removed in the Phase A cleanup (see `notes/CLEANUP_AND_TWEAKS_ROADMAP.MD`) — if you see references to it in old notes, it no longer exists in code.

### Vector search and embeddings

`services/vector_scope.py` / `vector_sense_search.py` wrap pgvector HNSW queries over `SenseEmbedding` (~1.55M rows; the HNSW index is ~6 GB). `embedding_provider.py` wraps the embedding model (`intfloat/multilingual-e5-base`; cosine similarity is only meaningful *within* one language pair — there's a constant anisotropy offset across pairs, see comments in `root_selection.py`). `embed_query` is LRU-cached (safe — deterministic inference, results copied on return); on CPU it's ~5–8% of a cold search, with the database phase dominating (Findings B-1.4).

**Production runs on CPU.** Development uses MPS; the production target is a 2-core ARM CPU (`EMBEDDING_DEVICE=cpu TORCH_NUM_THREADS=2`). Measured on CPU (Findings B-1.4, B-3.4), a 21-language 3×3 search makes ~195 `embed_query` calls (~5 s, 5–8% of a cold search); the database phase is 60–86% of wall time, so embedding is not the bottleneck. Batching was measured and dropped (B-2.2): bitwise-inexact for a gain of at most ~4 s. Mac CPU gate output is byte-identical to MPS (B-1.5). The gate references are `scripts/eval/publishC_baseline/post_cpu/` for master (C3) and `publishC_baseline/c5_mac_cpu/` for the first published copy (C-5.10). Each uvicorn worker loads its own model copy, so worker count is a RAM decision.

### Data pipeline (import-once, not request-path)

`app/importers/` and `app/extractors/` load the sense graph from external sources (Kaikki Wiktionary dumps, Open English WordNet / OMW). `app/review/` and `app/review_ui/` (Streamlit apps — `review_app.py`, `sense_admin_app.py`) are manual-review tooling for the imported/curated data, run standalone (`streamlit run app/review_ui/review_app.py`), not part of the API. Started that way, `sense_admin_app.py` saves to this Mac only. `app/seed.py` seeds dev data. None of this runs on the request path, and none of it ships in the production image.

### Byte-identity regression harness — read before touching engine code

This project's standing convention (see `notes/CLEANUP_AND_TWEAKS_ROADMAP.MD` appendix and `notes/MULTILINGUAL_EXPANSION_MODEL.md`) is: **measure before fixing, and verify semantic-engine changes don't alter output** using scripted diff tools in `backend/scripts/eval/`, not just `pytest`:

- `capture_engine_reference.py` / `capture_api_current.py` snapshot expansion output to `engine_reference.json` / `api_current.json`; `diff_reference.py` diffs them (word-sequence identity) — covers the **legacy single-tree path only**.
- `capture_parallel_reference.py` / `root_selection_diff.py` are the equivalent gates for the **parallel multilingual path** (`diff_reference.py` never exercises it, since `capture_api_current.py` issues English-only requests).
- `phase_timing.py` measures where search time goes; `http_concurrency.py` measures throughput against a running server (start that server with `ROOT_LLM_QUERY_TIME=0`).
- These are run after any change touching `multi_hop_expansion.py`, `parallel_expansion.py`, `root_selection.py`, `vector_scope.py`, `sense_reranker.py`, `dropdown_ranker.py`, `embedding_provider.py`, etc. — a 0-diff result is the bar, not a nice-to-have.
- `capture_api_current.py` no longer writes `SenseSelectionStat`: direct calls to the route count nothing. Ordinary local searches still do, and `most_used_sense_id` reads those counts, so pin root ids with `--reuse-from` if any happened between captures.
- The established-names invariant is 106,398 rows; a change that alters it is a finding, not a side effect.
- The usage-statistics fingerprint, recorded before and after every gate run, is `count(*) | sum(selection_count) | max(last_selected_at)` over `live.sense_selection_stats`. `scripts/eval/db_preflight.py` prints it, read-only and without docker, through the model, so it follows the table.

Additional rules for the publishing work:
- **Gates certify production only when run in production's configuration**: `EMBEDDING_DEVICE=cpu TORCH_NUM_THREADS=2 RANKING_STATS_WRITE=0`, with the query-time LLM off. Say which configuration a gate ran in when reporting it.
- **Record baselines before changing anything**, and report gate output as-is.
- **Any non-zero diff is the user's decision.** Never regenerate a reference file to make a gate pass without explicit approval in the current session.

If you're asked to change ranking/traversal/root-selection behavior, check `notes/MULTILINGUAL_EXPANSION_MODEL.md` and `notes/CLEANUP_AND_TWEAKS_ROADMAP.MD` first — both are living decision records with a lot of "we measured X, rejected Y because Z" history that will stop you from re-deriving already-rejected approaches.

## Data sources and licensing

- **Live sources (13):** awn4, kaikki, llm-root, lsg, odenet, oewn-2025, omw-arb, omw-cmn, omw-el, omw-es, omw-he, omw-ja, omw-pl. Relation provenances are constrained by `ck_sense_relations_provenance`.
- **Manifests:** Every live source needs `backend/data/source_manifests/<slug>/source_manifest.json`. The public attribution page is generated from these manifests (Stage 4), not written by hand.
- **`/sources` is generated:** `backend/scripts/attribution/build_sources.py` reads `live_sources.txt`, the manifests, `_licenses/` (verbatim license texts with recorded sha256) and `_models/`, and writes `frontend/src/data/sources.generated.json`. After any manifest, license-text or live-list change, run it and commit the JSON; `backend/tests/test_sources_attribution.py` fails otherwise. A new live source needs a manifest first, and `check_restore.sh` fails a restored database whose `sources` has a slug not in `live_sources.txt`.
- **Share-alike:** Kaikki/Wiktionary, OdeNet, OMW Arabic and LSG are CC BY-SA. Nothing in the product — terms, UI copy, API behaviour — may restrict reuse of the displayed data or imply the data is exclusive. `llm-root` content is machine-generated (Gemini) from Wiktionary-derived text and must be labelled as such.
- **Excluded — never import or reintroduce:** ruwordnet (non-commercial license), latin-wordnet (license ambiguity), ChineseNames (declined; Chinese comes from Kaikki only). icewordnet has a manifest but is not imported; don't import it without an explicit decision.
- **New sources:** Adding any new data source requires an explicit user decision and a license check first.

## Frontend structure

- `src/app/page.tsx` — landing page; `src/components/landing/` draws and animates its example tree from `src/data/landing-*.json`. A meaning picked there goes to `/generate` through `features/generator/pending-search.ts`, in memory only.
- `src/app/generate/page.tsx` — main search page. It renders `src/components/search/ResultsPage.tsx` (a client component), which owns the search, its states and the selectors.
- `src/components/search/SearchBox.tsx` — the one search box (landing page and top bar), with the meaning list.
- `src/components/results/` — the five views: `CardsView`, `CollapsedView`, `TreeCompactView`, `TreeMapView`, `TreeWheelView`. All take `ResultsViewProps`. `tree/` holds the Map and Wheel layouts (pure functions), their shared stage and hover card.
  - `tree/zoom.ts`, `tree/ZoomButtons.tsx`: Wheel only (T8). The wheel opens whole. `Zoom` is plain DOM and owns the box's height, the wheel's real size and the scroll position; `transform` only covers a step or a gesture. It adds its own wheel, touch and Safari gesture listeners, because React's are passive. Map uses the same `TreeStage` without `readingScale`, so without zoom.
- `src/components/results/motion/` — the transitions (T7). The page is always in its final state and animations only cover it; timers, never the end of an animation, decide what shows. Reduced motion or a hidden tab: every change at once.
  - `timing.ts`: times, easings, `isCalm()`, and `play()`, the only way to start an animation here (it returns null instead of throwing).
  - `useShown.ts`: what is chosen (selectors, searches) and what is shown (results). View and sort fade, everything else moves. Also brings in the results of a repeated search.
  - `movement.ts`: `move(change)` slides what stays, fades what leaves or is new, and keeps the reading place. Items are marked `data-move="<stable id>"`. Call `finishMovement()` before changing an item in place, such as opening details.
  - `drawing.ts`, `paths.ts`: the same for Map and Wheel, from the layouts' numbers. Every drawn part needs a stable `key`. A Wheel with more than 400 words on screen (`MOST_WORDS`) fades as a whole instead.
- `src/features/generator/` — pure logic, no React. `view-model.ts`: `buildModel()` turns API results plus the selectors into sections and trees, and `factsFor()` is the one source for every detail panel and hover card. `result-model.ts`: names, labels, trees. `result-rules.ts`: filters, sorting, language groups.
- `factsFor()` holds the "Matched by AI…" sentence, a licensing requirement: every view with details must keep showing `matchNote`. Its `ROOT_RUNG_NOTES` mirrors the backend's rungs by hand.
- `src/app/globals.css` — colour tokens for light and dark (the browser decides; no switch). Use them through Tailwind (`bg-panel`, `text-mute`), never raw colours. Green means name, gold means word. Fonts are in `src/lib/fonts.ts`, served from our own site.
- Never store anything in the browser, and never put the typed word in a page's address (the privacy page promises the first).
- `src/lib/api/explore.ts` — typed fetch wrappers for the backend endpoints, built on `src/lib/api/base.ts` (`apiUrl()`: a relative `/api` by default; `NEXT_PUBLIC_API_BASE_URL` overrides it at build time).
- `src/features/generator/types.ts` — shared result/request types mirroring the backend Pydantic schemas (`app/schemas/generate.py`, `app/schemas/explore_v2.py`) — keep them in sync manually, there's no codegen.

**Next.js 16 has breaking changes** — APIs, conventions, and file structure may differ from your training data. Read the relevant guide in `frontend/node_modules/next/dist/docs/` before writing Next.js code (metadata, sitemap, robots, routing), and heed deprecation notices.

The site is used mostly on phones (baby-name browsing), and searches can take seconds on production CPU. Design mobile-first, with honest loading and "busy" states.

## Publishing work

The site launched on 2026-12-30 and Stages 0–7 are done. Later work arrives as tickets; these rules still apply to it.

The plan was `notes/PUBLISHING_ROADMAP.md` (Stages 0–7), sequenced into Manual and Claude Code sections in `notes/publishing_roadmap_breakdowns/PARTITION.md`. Tasks arrive as a handoff for one Claude Code section. Read that section and the roadmap Stage parts it names before planning, and do only that section.

**Stage labels:**
- **Claude Code:** implement it.
- **Split:** implement and run what the brief says; the user reads gate results and makes the calls.
- **You (the user):** do not execute. You may draft scripts or docs for these stages only when a brief asks.

**Workflow:**
- Plan first, in plan mode. The plan lists the files to touch, the tests and gates to run, and the stop-and-ask points it expects to hit. Wait for approval before implementing.
- Work happens directly on `main`. The user makes every commit and push; you never do.
- Log every finding in the `# Findings Log` section at the bottom of `notes/PUBLISHING_ROADMAP.md`, in the same format as the Findings Log sections of the previous `notes/*_ROADMAP*.md` files. Append only; never edit existing entries or the roadmap's Stages. Log the real output of any test you run, not a verdict.
- Stay in scope: no "while I'm in here" changes. Note them for the user instead.
- Approved plans are often run in auto mode. A handoff may pre-approve specific stop-and-ask items by name. If you reach a stop-and-ask condition the handoff does not name, log it in the Findings Log and end the section there. Do not work around it or continue past it.

**Stop and ask before:**
- any schema change in `app/models/semantic.py`, or a migration touching reference tables;
- changing `embed_query` caching, `build_query_text_from_selected_senses`, or root-selection calibration constants;
- accepting any gate diff;
- adding a dependency the brief doesn't name;
- writing license or attribution wording the manifests don't support;
- anything that touches production (Safety rule 2).

**Production target** (so decisions made in different stages converge):
- `docker-compose.prod.yml`: Caddy reverse proxy (`/` → frontend, `/api/*` → backend, automatic HTTPS), a CPU-only backend image with the model baked in (`HF_HUB_OFFLINE=1`), and Postgres on the internal network only, with no published port.
- Images are built for `linux/arm64` (the free-tier host). An amd64 build is added when moving to an x86 host (roadmap 6h; Findings E-0.7).
- Images are built on the Mac with the server's `SITE_URL` and shipped over SSH (`docker save` / `docker load`); the server never builds images (Findings E-0.7).
- The server is an Oracle A1: 2 CPUs, 12 GB memory, a 150 GB data volume, and `DB_MEMORY_LIMIT=9g`.
- Postgres schema `public` holds reference data and is replaced wholesale on each publish. Schema `live` holds live-traffic data (and later accounts) and is never touched by publishing.
- The app connects as a least-privilege role: read-only on `public`, writes only to `live`.
- Production defaults: `ROOT_LLM_QUERY_TIME=0`, ranking-stats writes off until the env file turns them on (and off during every publish), API docs off, `includeHidden` ignored, one uvicorn worker with an explicit thread count, rate limits on expensive endpoints.
- Search behaviour (Findings B-4.1–B-4.4): every search from 0×0 to 3×3 is allowed; width × depth ≥ 4 is "large", at most one at a time. Target on the server: normal searches within 30 s COLD median, large ones within the 300 s timeout without blocking a normal one. Measured there: a new 1×1 takes about 20–35 s, a 3×3 about 1.5–4 minutes (97–222 s). Limits are `SEARCH_*` settings, so tightening them is a configuration change.
- No monetization at launch. Ads and user accounts may come later, so don't design anything that blocks them.

**Publishing status** (the user updates this as stages merge):

| Stage | Status |
|---|---|
| 0 Repo prep | done (Breakdown A) |
| 1 CPU readiness | done (Breakdown B) |
| 2 Production data build | done (Breakdown C) |
| 3 Configuration and hardening | done (Breakdown A) |
| 4 Name, legal pages, UI | done (Breakdown D) |
| 5 Findability | done (Breakdown D, E3) |
| 6 Hosting and first publish | done (Breakdown E) |
| 7 Launch verification | done (launched 2026-12-30) |

## Notes directory

`notes/*.md` are living design/decision documents, not historical archives — check them before making non-trivial changes to search ranking, root selection, multilingual traversal, or the search UI, since they record prior measurements and explicitly rejected approaches. `notes/CLEANUP_AND_TWEAKS_ROADMAP.MD` tracks cleanup phases (A–D) against `git log`; `notes/PUBLISHING_ROADMAP.md` is the publishing record. Commit IDs from 2026-10-13 on changed on 2026-12-31, so older entries name IDs that `notes/commit_id_map.txt` maps to the current ones.

`notes/` is gitignored: it exists only on this machine, so don't assume CI can see it. The runbooks live there too: `notes/publish-runbook.md` (new reference data) and `notes/operations.md` (everything else, moving to another server included; there is no separate move-host runbook).