"""The result cache (Ticket B): key, memory bound, single-flight, and the
cached /explore-v2 route.

Same approach as test_explore_limits_admission.py: the app comes from
create_app(), get_db points at a file-backed SQLite engine, and the search is
a controllable fake, so nothing here reaches Postgres or the engine.
"""
from __future__ import annotations

import logging
import os
import threading
import time

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

import app.models  # noqa: F401
from app import result_cache
from app.api.routes import explore_v2 as route
from app.config import Settings
from app.db.base import Base
from app.db.session import get_db
from app.main import create_app
from app.models.semantic import SenseSelectionEvent
from app.result_cache import (
    ENTRY_OVERHEAD_BYTES, KEY_FIELDS, NOT_IN_KEY, ResultCache, result_key,
)
from app.schemas.explore_v2 import (
    ExploreV2Request, ExploreV2Response, ExploreV2Result, TreeSummary,
)
from app.search_admission import SearchTimeout


def _wait_until(cond, timeout=3.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.01)
    return False


def _bg(fn, out: list, *args, **kw):
    th = threading.Thread(target=lambda: out.append(fn(*args, **kw)))
    th.start()
    return th


# -- the key --------------------------------------------------------------------

# Every field away from its default, and an alternative value for each.
_BASE = dict(selectedSenseIds=[1, 2], queryText="a", expansionCount=2,
             language="en", minLength=1, maxLength=9, width=2, depth=2,
             languageCodes=["en", "ru"], includeOtherOrigins=True)
_OTHER = dict(selectedSenseIds=[1, 3], queryText="b", expansionCount=3,
              language="ru", minLength=2, maxLength=8, width=3, depth=3,
              languageCodes=["en"], includeOtherOrigins=False)


def _key(**changes) -> bytes:
    return result_key(ExploreV2Request(**{**_BASE, **changes}))


def test_every_request_field_is_in_the_key_or_excluded_with_a_reason():
    """A field added to ExploreV2Request must be decided on here: forgetting
    one that changes results would serve one search's results for another."""
    for name in ExploreV2Request.model_fields:
        in_key, excluded = name in KEY_FIELDS, name in NOT_IN_KEY
        assert in_key != excluded, (
            f"{name}: add it to KEY_FIELDS, or to NOT_IN_KEY with a reason")
        if excluded:
            assert NOT_IN_KEY[name].strip(), name
        assert name in _OTHER, f"{name}: add a value to _BASE and _OTHER"
        # The declaration is also what the key actually does.
        assert (_key(**{name: _OTHER[name]}) != _key()) is in_key, name
    declared = set(KEY_FIELDS) | set(NOT_IN_KEY)
    assert declared == set(ExploreV2Request.model_fields)
    assert set(NOT_IN_KEY) == {"queryText", "expansionCount"}


def test_language_codes_are_a_set_and_null_is_not_a_list():
    assert _key(languageCodes=["ru", "en", "ru"]) == _key()
    keys = {_key(languageCodes=None), _key(languageCodes=[]), _key()}
    assert len(keys) == 3


def test_sense_order_matters():
    assert _key(selectedSenseIds=[2, 1]) != _key()


def test_width_is_effective_width():
    assert _key(width=None, expansionCount=2) == _key(width=2)
    assert _key(width=None, expansionCount=3) != _key(width=2)


def test_key_size_does_not_depend_on_the_request():
    assert len(_key(languageCodes=["x" * 1000] * 1000)) == len(_key())


# -- memory bound ---------------------------------------------------------------

def _fill(cache: ResultCache, key: bytes, body: bytes) -> None:
    got, hit = cache.serve(key, lambda lead: lead(lambda: body),
                           wait_timeout=None)
    assert got == body and not hit


def _has(cache: ResultCache, key: bytes) -> bool:
    return key in cache._entries


def test_stored_bytes_never_exceed_the_cap():
    cache = ResultCache(max_bytes=50_000)
    for i in range(200):
        # Random bytes don't compress, so sizes are real.
        _fill(cache, b"k%d" % i, os.urandom(1000 + 37 * (i % 50)))
        assert cache.stored_bytes <= cache.max_bytes
    assert 0 < len(cache) < 200
    assert cache.stored_bytes == sum(
        len(b) + ENTRY_OVERHEAD_BYTES for b in cache._entries.values())


def test_many_tiny_entries_are_bounded_too():
    cache = ResultCache(max_bytes=20 * ENTRY_OVERHEAD_BYTES)
    for i in range(500):
        _fill(cache, b"k%d" % i, b"{}")
    assert len(cache) < 20


def test_least_recently_used_goes_first():
    cache = ResultCache(max_bytes=3 * (1100 + ENTRY_OVERHEAD_BYTES))
    for k in (b"a", b"b", b"c"):
        _fill(cache, k, os.urandom(1000))
    _, hit = cache.serve(b"a", lambda lead: pytest.fail("searched"),
                         wait_timeout=None)
    assert hit
    _fill(cache, b"d", os.urandom(1000))
    assert _has(cache, b"a") and not _has(cache, b"b")


def test_a_result_bigger_than_the_cap_is_returned_but_not_stored():
    cache = ResultCache(max_bytes=1000)
    _fill(cache, b"k", os.urandom(5000))
    assert len(cache) == 0 and cache.stored_bytes == 0


def test_bodies_are_stored_compressed():
    cache = ResultCache(max_bytes=10_000)
    _fill(cache, b"k", b"a" * 1_000_000)
    assert _has(cache, b"k") and cache.stored_bytes < 10_000


# -- the route ------------------------------------------------------------------

def _cfg(**overrides) -> Settings:
    base = dict(database_url="postgresql+psycopg://test@localhost/test",
                prewarm_on_startup=False, sentry_dsn=None,
                result_cache_enabled=True, search_limits_enabled=True,
                search_admission_enabled=True, ranking_stats_write=False)
    base.update(overrides)
    return Settings(_env_file=None, **base)  # type: ignore[call-arg]


@pytest.fixture
def engine(tmp_path):
    base = create_engine(f"sqlite+pysqlite:///{tmp_path / 'cache.db'}",
                         connect_args={"check_same_thread": False})
    eng = base.execution_options(schema_translate_map={"live": None})
    Base.metadata.create_all(eng)
    yield eng
    base.dispose()


def _response(request: ExploreV2Request) -> ExploreV2Response:
    """Non-English text, escapes, and floats whose JSON form varies between
    serializers (exponents, long fractions, -0.0)."""
    return ExploreV2Response(
        selectedSenseIds=request.selectedSenseIds, expandedSenses=[],
        results=[ExploreV2Result(
            id=f"sense-{i}", name=name, category="translation",
            meaning='a "quoted" \\ meaning\n\u2028 \x7f </script>',
            language="Русский", explanation="свет > 光 é 😀",
            matchType="expanded", matchedSenseId=i, relationshipType="synonym",
            relationshipWeight=weight, partOfSpeech="noun")
            for i, (name, weight) in enumerate([
                ("свет", 0.1 + 0.2), ("光", 1e-07), ("אור", 1e16),
                ("ضوء", 1.0), ("φως", -0.0), ("light", 1.5e300),
                ("null", None)])],
        treeSummaries=[TreeSummary(
            languageCode="ru", language="Russian", rootWord="свет",
            rootRung="primary", nodeCount=1, pivotedCount=0)],
    )


class Harness:
    """The app with a fake search: `block` makes it wait for `release`, and
    `error` makes it fail once released."""

    def __init__(self, engine, cfg: Settings, monkeypatch) -> None:
        self.app = create_app(cfg)
        self.searches = 0
        self.threads: list[str] = []
        self.block = False
        self.error: Exception | None = None
        self.release = threading.Event()

        def override():
            db = Session(bind=engine, autoflush=False)
            try:
                yield db
            finally:
                db.close()

        self.app.dependency_overrides[get_db] = override

        def fake_search(db, request, commit=None, *, record):
            self.searches += 1
            self.threads.append(threading.current_thread().name)
            if self.block:
                self.release.wait(10)
            if self.error is not None:
                raise self.error
            if record:
                for sense_id in request.selectedSenseIds:
                    route.record_sense_selection(
                        db, sense_id=sense_id, query_text=request.queryText)
            (commit or db.commit)()
            return _response(request)

        monkeypatch.setattr(route, "_run_search", fake_search)
        self.client = TestClient(self.app, raise_server_exceptions=False)

    @property
    def cache(self) -> ResultCache:
        return self.app.state.result_cache

    @property
    def admission(self):
        return self.app.state.search_policy.admission

    def post(self, sense=1, width=1, depth=1, **extra):
        return self.client.post("/explore-v2", json={
            "selectedSenseIds": [sense], "width": width, "depth": depth,
            "languageCodes": ["en"], **extra})


def _state(response) -> str | None:
    return response.headers.get("X-Result-Cache")


def test_off_is_todays_path_with_no_header(engine, monkeypatch):
    h = Harness(engine, _cfg(result_cache_enabled=False), monkeypatch)
    with h.client:
        first, second = h.post(), h.post()
    assert h.cache is None
    assert first.status_code == second.status_code == 200
    assert _state(first) is None and _state(second) is None
    assert h.searches == 2


@pytest.mark.parametrize("admission", [True, False])
def test_off_miss_and_hit_send_the_same_raw_bytes(engine, monkeypatch, admission):
    off = Harness(engine, _cfg(result_cache_enabled=False,
                               search_admission_enabled=admission), monkeypatch)
    with off.client:
        plain = off.post()
    on = Harness(engine, _cfg(search_admission_enabled=admission), monkeypatch)
    with on.client:
        miss, hit = on.post(), on.post()
    assert (_state(miss), _state(hit)) == ("miss", "hit")
    assert on.searches == 1
    assert "光".encode() in plain.content
    assert plain.content == miss.content == hit.content
    assert (plain.headers["content-type"] == miss.headers["content-type"]
            == hit.headers["content-type"])


def test_a_hit_needs_no_search_slot(engine, monkeypatch):
    h = Harness(engine, _cfg(search_queue_size=0), monkeypatch)
    out: list = []
    with h.client:
        assert _state(h.post(sense=1)) == "miss"
        h.block = True
        threads = [_bg(h.post, out, sense=s) for s in (2, 3)]
        assert _wait_until(lambda: h.admission.running == 2)
        assert h.post(sense=4).status_code == 503       # really full
        assert _state(h.post(sense=1)) == "hit"
        h.release.set()
        for th in threads:
            th.join(5)


def test_limits_are_checked_before_the_cache(engine, monkeypatch):
    with (h := Harness(engine, _cfg(), monkeypatch)).client:
        r = h.post(width=4)
    assert r.status_code == 422 and h.searches == 0 and len(h.cache) == 0


def test_result_survives_a_504(engine, monkeypatch):
    h = Harness(engine, _cfg(search_timeout_seconds=0.3), monkeypatch)
    h.block = True
    with h.client:
        r = h.post()
        assert r.status_code == 504 and _state(r) is None
        assert len(h.cache) == 0
        h.release.set()
        assert _wait_until(lambda: len(h.cache) == 1)
        assert _state(h.post()) == "hit"
    assert h.searches == 1 and h.threads == ["search-worker"]


def test_a_retry_after_a_504_joins_the_running_search(engine, monkeypatch):
    h = Harness(engine, _cfg(search_timeout_seconds=0.5), monkeypatch)
    h.block = True
    out: list = []
    with h.client:
        assert h.post().status_code == 504
        th = _bg(h.post, out)
        assert _wait_until(lambda: h.cache.waiters == 1)
        h.release.set()
        th.join(5)
    assert out[0].status_code == 200 and _state(out[0]) == "hit"
    assert h.searches == 1


def test_identical_searches_at_once_run_once(engine, monkeypatch):
    h = Harness(engine, _cfg(), monkeypatch)
    h.block = True
    out: list = []
    with h.client:
        threads = [_bg(h.post, out) for _ in range(5)]
        assert _wait_until(lambda: h.cache.waiters == 4)
        assert h.admission.running == 1 and h.admission.waiting == 0
        h.release.set()
        for th in threads:
            th.join(5)
    assert h.searches == 1 and h.cache.waiters == 0
    assert sorted(_state(r) for r in out) == ["hit"] * 4 + ["miss"]
    assert len({r.content for r in out}) == 1


@pytest.mark.parametrize("error", [
    HTTPException(503, {"code": "x", "message": "m", "retryAfter": 7},
                  {"Retry-After": "7"}),
    RuntimeError("database down: secret-value"),
])
def test_waiters_share_a_failure_and_nothing_is_stored(engine, monkeypatch, error):
    h = Harness(engine, _cfg(), monkeypatch)
    h.block, h.error = True, error
    out: list = []
    with h.client:
        threads = [_bg(h.post, out) for _ in range(3)]
        assert _wait_until(lambda: h.cache.waiters == 2)
        h.release.set()
        for th in threads:
            th.join(5)
        assert len(out) == 3 and h.searches == 1        # no retries
        assert len({(r.status_code, r.content, r.headers.get("Retry-After"))
                    for r in out}) == 1
        assert out[0].status_code == getattr(error, "status_code", 500)
        assert all(_state(r) is None for r in out)
        assert len(h.cache) == 0
        # The next new request starts a new search.
        h.error = None
        assert _state(h.post()) == "miss"
    assert h.searches == 2


def test_each_waiter_gets_its_own_error_object():
    original = HTTPException(503, {"code": "x"}, {"Retry-After": "7"})
    a, b = (result_cache._error_for_waiter(original) for _ in range(2))
    assert a is not b and a is not original
    assert a.detail == original.detail and a.detail is not original.detail
    assert a.headers == original.headers
    # A non-HTTP error's text can hold SQL values: only its type is passed on.
    other = result_cache._error_for_waiter(RuntimeError("secret-value"))
    assert "secret-value" not in str(other)


def test_waiters_share_a_leader_refused_by_admission(engine, monkeypatch):
    # The leader queues for a slot, a second request joins it, and the
    # leader's queue wait runs out before any search starts.
    h = Harness(engine, _cfg(search_queue_wait_seconds=0.6), monkeypatch)
    h.block = True
    busy: list = []
    out: list = []
    with h.client:
        blockers = [_bg(h.post, busy, sense=s) for s in (2, 3)]
        assert _wait_until(lambda: h.admission.running == 2)
        leader = _bg(h.post, out)
        assert _wait_until(lambda: h.admission.waiting == 1)
        waiter = _bg(h.post, out)
        assert _wait_until(lambda: h.cache.waiters == 1)
        leader.join(5)
        waiter.join(5)
        assert [r.status_code for r in out] == [503, 503]
        assert {r.json()["detail"]["code"] for r in out} == {"search_queue_timeout"}
        assert {r.headers["Retry-After"] for r in out} == {"1"}
        h.release.set()
        for th in blockers:
            th.join(5)
        assert _state(h.post()) == "miss"


def test_a_waiter_keeps_its_own_timeout():
    cache = ResultCache(max_bytes=10_000)
    release = threading.Event()
    out: list = []

    def compute() -> bytes:
        release.wait(5)
        return b"{}"

    leader = _bg(cache.serve, out, b"k", lambda lead: lead(compute),
                 wait_timeout=None)
    assert _wait_until(lambda: b"k" in cache._flights)
    t0 = time.monotonic()
    with pytest.raises(SearchTimeout) as exc:
        cache.serve(b"k", lambda lead: pytest.fail("searched"),
                    wait_timeout=0.2)
    assert 0.15 < time.monotonic() - t0 < 2
    assert exc.value.status_code == 504 and cache.waiters == 0
    release.set()
    leader.join(5)
    assert out == [(b"{}", False)] and len(cache) == 1


def test_waiters_are_capped(engine, monkeypatch):
    monkeypatch.setattr(result_cache, "MAX_WAITERS", 1)
    h = Harness(engine, _cfg(), monkeypatch)
    h.block = True
    out: list = []
    with h.client:
        threads = [_bg(h.post, out) for _ in range(2)]
        assert _wait_until(lambda: h.cache.waiters == 1)
        refused = h.post()
        h.release.set()
        for th in threads:
            th.join(5)
    assert refused.status_code == 503
    assert refused.json()["detail"]["code"] == "search_queue_full"
    assert refused.headers["Retry-After"] == "30"
    assert [r.status_code for r in out] == [200, 200]   # the flight is unharmed


@pytest.mark.parametrize(("write", "expected"), [(True, 2), (False, 0)])
def test_a_hit_records_the_selection_only_when_writes_are_on(
        engine, monkeypatch, write, expected):
    h = Harness(engine, _cfg(ranking_stats_write=write), monkeypatch)
    with h.client:
        assert _state(h.post(sense=42, queryText="one")) == "miss"
        assert _state(h.post(sense=42, queryText="two")) == "hit"
    with Session(bind=engine) as s:
        assert s.scalar(select(func.count()).select_from(
            SenseSelectionEvent)) == expected


def test_direct_calls_bypass_the_cache(engine, monkeypatch):
    # The eval harnesses call the route as a function and read a model back.
    h = Harness(engine, _cfg(search_admission_enabled=False), monkeypatch)
    request = ExploreV2Request(selectedSenseIds=[1], width=1)
    with Session(bind=engine) as db:
        for _ in range(2):
            got = route.explore_v2(request, db=db,
                                   policy=h.app.state.search_policy)
            assert isinstance(got, ExploreV2Response)
    assert h.searches == 2


# -- logs -----------------------------------------------------------------------

@pytest.mark.parametrize(("overrides", "expected"), [
    ({}, "result_cache=[max_mb=64]"),
    ({"result_cache_max_mb": 5}, "result_cache=[max_mb=5]"),
    ({"result_cache_enabled": False}, "result_cache=[off]"),
])
def test_posture_line_shows_the_cache_state(monkeypatch, caplog, overrides, expected):
    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        with TestClient(create_app(_cfg(**overrides))):
            pass
    posture = [r.getMessage() for r in caplog.records
               if r.getMessage().startswith("posture:")]
    assert len(posture) == 1 and expected in posture[0]


def test_nothing_logs_words_or_sense_ids(engine, monkeypatch, caplog):
    h = Harness(engine, _cfg(), monkeypatch)
    with caplog.at_level(logging.DEBUG):
        with h.client:
            for _ in range(2):
                h.post(sense=987654321, queryText="zyzzyva")
    assert "987654321" not in caplog.text and "zyzzyva" not in caplog.text
