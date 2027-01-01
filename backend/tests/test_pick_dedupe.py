"""Counting picks: one visitor's repeats count once (app/pick_dedupe.py), and
the whole _count_pick step of POST /explore-v2.

Same approach as test_result_cache.py: create_app(), a file-backed SQLite
engine, and a fake search, so nothing here reaches Postgres or the engine.
"""
from __future__ import annotations

import logging
import threading
import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

import app.models  # noqa: F401
from app import pick_dedupe
from app.api.routes import explore_v2 as route
from app.config import Settings
from app.db.base import Base
from app.db.session import get_db
from app.main import create_app
from app.models.generated_name import Language
from app.models.semantic import (
    Lexeme, Sense, SenseSelectionEvent, SenseSelectionStat, Source,
)
from app.pick_dedupe import NO_ADDRESS, PickDedupe, visitor_of
from app.schemas.explore_v2 import ExploreV2Request, ExploreV2Response

DAY = 24 * 3600


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


# -- PickDedupe -----------------------------------------------------------------

def test_a_repeat_is_refused_until_the_window_ends():
    clock = Clock()
    d = PickDedupe(DAY, clock=clock)
    assert d.claim("192.0.2.1", 1)
    clock.now += DAY - 1
    assert d.claim("192.0.2.1", 1) is None      # and doesn't extend the window
    assert d.claim("192.0.2.2", 1)
    assert d.claim("192.0.2.1", 2)
    clock.now += 1
    assert d.claim("192.0.2.1", 1)


@pytest.mark.parametrize(("address", "visitor"), [
    ("192.0.2.1", "192.0.2.1"),
    ("2001:db8:1:2:3:4:5:6", "2001:db8:1:2::"),
    ("2001:db8:1:2:ffff::9", "2001:db8:1:2::"),
    ("2001:db8:1:3::1", "2001:db8:1:3::"),
    ("::ffff:192.0.2.1", "192.0.2.1"),
    ("fe80::1%eth0", "fe80::"),
    ("testclient", "testclient"),
    ("999.1.1.1", "999.1.1.1"),
    ("", NO_ADDRESS),
    (None, NO_ADDRESS),
])
def test_who_counts_as_one_visitor(address, visitor):
    assert visitor_of(address) == visitor


@pytest.mark.parametrize("address", [None, "", "testclient", "not an ip", "\udc80"])
def test_a_missing_or_invalid_address_still_dedupes(address):
    d = PickDedupe(DAY)
    assert d.claim(address, 1)
    assert d.claim(address, 1) is None


def test_release_lets_the_pick_count_again():
    d = PickDedupe(DAY)
    token = d.claim("192.0.2.1", 1)
    d.release(token)
    d.release(token)                            # harmless twice
    assert d.claim("192.0.2.1", 1)


def test_entries_are_capped_oldest_first():
    d = PickDedupe(DAY, max_entries=3)
    for sense in range(1, 5):
        assert d.claim("192.0.2.1", sense)
    assert len(d) == 3
    assert d.claim("192.0.2.1", 4) is None
    assert d.claim("192.0.2.1", 1)              # the oldest was dropped


def test_purge_drops_only_expired_entries():
    clock = Clock()
    d = PickDedupe(DAY, clock=clock)
    d.claim("192.0.2.1", 1)
    clock.now += 10
    d.claim("192.0.2.1", 2)
    clock.now += DAY - 10
    d.purge()
    assert len(d) == 1


def test_only_keyed_hashes_are_stored():
    a, b = PickDedupe(DAY), PickDedupe(DAY)
    token = a.claim("192.0.2.1", 1)
    assert list(a._seen) == [token] and len(token) == 16
    assert b"192.0.2.1" not in token
    assert b.claim("192.0.2.1", 1) != token     # a new random key per process


def test_simultaneous_claims_give_one_winner():
    d = PickDedupe(DAY)
    barrier = threading.Barrier(20)
    out: list = []

    def go():
        barrier.wait()
        out.append(d.claim("192.0.2.1", 1))

    threads = [threading.Thread(target=go) for _ in range(20)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert len([t for t in out if t]) == 1


# -- the route ------------------------------------------------------------------

SENSE, OTHER_SENSE, GHOST = 1, 2, 987654321


def _cfg(**overrides) -> Settings:
    base = dict(database_url="postgresql+psycopg://test@localhost/test",
                prewarm_on_startup=False, sentry_dsn=None,
                ranking_stats_write=True)
    base.update(overrides)
    return Settings(_env_file=None, **base)  # type: ignore[call-arg]


@pytest.fixture
def engine(tmp_path):
    base = create_engine(f"sqlite+pysqlite:///{tmp_path / 'picks.db'}",
                         connect_args={"check_same_thread": False})
    eng = base.execution_options(schema_translate_map={"live": None})
    Base.metadata.create_all(eng)
    with Session(bind=eng) as s:
        src = Source(name="t", source_type="t")
        en = Language(name="English", code="en", script="Latn")
        s.add_all([src, en])
        s.flush()
        lx = Lexeme(language_id=en.id, lemma="brave", normalized_lemma="brave",
                    part_of_speech="adj", source_id=src.id,
                    source_entry_id="e", raw_entry={})
        s.add(lx)
        s.flush()
        for i in (SENSE, OTHER_SENSE):
            s.add(Sense(id=i, lexeme_id=lx.id, source_id=src.id,
                        source_locator=f"e:{i}", sense_index=i, definition="d"))
        s.commit()
    yield eng
    base.dispose()


class Site:
    def __init__(self, engine, monkeypatch, **cfg) -> None:
        self.engine = engine
        self.app = create_app(_cfg(**cfg))
        self.error: Exception | None = None
        self.release: threading.Event | None = None

        def override():
            with Session(bind=engine, autoflush=False) as db:
                yield db

        self.app.dependency_overrides[get_db] = override

        def fake_search(db, request, commit=None):
            if self.release is not None:
                self.release.wait(10)
            if self.error is not None:
                raise self.error
            (commit or db.commit)()
            return ExploreV2Response(selectedSenseIds=request.selectedSenseIds,
                                     expandedSenses=[], results=[])

        monkeypatch.setattr(route, "_run_search", fake_search)

    def search(self, senses=(SENSE,), address="192.0.2.1", headers=None,
               **extra):
        client = TestClient(self.app, client=(address, 1),
                            raise_server_exceptions=False)
        return client.post("/explore-v2", headers=headers, json={
            "selectedSenseIds": list(senses), "width": 1, "depth": 1,
            "languageCodes": ["en"], **extra})

    def counts(self) -> dict[int, int]:
        with Session(bind=self.engine) as s:
            assert s.scalar(select(func.count())
                            .select_from(SenseSelectionEvent)) == 0
            return {r.sense_id: r.selection_count
                    for r in s.scalars(select(SenseSelectionStat))}


PATHS = {
    "direct": dict(),
    "admission": dict(search_admission_enabled=True),
    "cache": dict(result_cache_enabled=True),
    "cache+admission": dict(result_cache_enabled=True,
                            search_admission_enabled=True),
}


@pytest.mark.parametrize("path", PATHS)
def test_each_visitor_adds_one_on_every_path(engine, monkeypatch, path):
    site = Site(engine, monkeypatch, **PATHS[path])
    first = site.search()
    assert first.status_code == 200 and site.counts() == {SENSE: 1}
    site.search()                               # the same visitor again
    assert site.counts() == {SENSE: 1}
    second = site.search(address="192.0.2.2")
    assert site.counts() == {SENSE: 2}
    if "cache" in path:
        assert [r.headers["X-Result-Cache"] for r in (first, second)] == [
            "miss", "hit"]
    with Session(bind=engine) as s:
        assert s.get(SenseSelectionStat, SENSE).last_selected_at is not None


def test_a_repeat_counts_after_the_window(engine, monkeypatch):
    site = Site(engine, monkeypatch)
    clock = Clock()
    site.app.state.pick_dedupe._clock = clock
    site.search()
    clock.now += DAY
    site.search()
    assert site.counts() == {SENSE: 2}


def test_zero_hours_counts_every_search(engine, monkeypatch):
    site = Site(engine, monkeypatch, ranking_stats_repeat_hours=0)
    assert site.app.state.pick_dedupe is None
    for _ in range(3):
        site.search()
    assert site.counts() == {SENSE: 3}


def test_two_addresses_in_one_ipv6_64_are_one_visitor(engine, monkeypatch):
    site = Site(engine, monkeypatch)
    site.search(address="2001:db8:1:2::1")
    site.search(address="2001:db8:1:2:aaaa::2")
    assert site.counts() == {SENSE: 1}


def test_only_the_first_meaning_counts(engine, monkeypatch):
    site = Site(engine, monkeypatch)
    site.search(senses=(SENSE, OTHER_SENSE))
    assert site.counts() == {SENSE: 1}


def test_unknown_ids_store_nothing(engine, monkeypatch):
    site = Site(engine, monkeypatch)
    assert site.search(senses=(GHOST,)).status_code == 200
    assert site.counts() == {}


@pytest.mark.parametrize("path", PATHS)
def test_failed_searches_are_not_counted(engine, monkeypatch, path):
    site = Site(engine, monkeypatch, **PATHS[path])
    site.error = RuntimeError("search failed")
    assert site.search().status_code == 500
    assert site.counts() == {} and len(site.app.state.pick_dedupe) == 0


@pytest.mark.parametrize("path", ["admission", "cache+admission"])
def test_timed_out_searches_are_not_counted(engine, monkeypatch, path):
    site = Site(engine, monkeypatch, search_timeout_seconds=0.2, **PATHS[path])
    site.release = threading.Event()
    assert site.search().status_code == 504
    site.release.set()
    admission = site.app.state.search_policy.admission
    end = time.monotonic() + 3
    while admission.running and time.monotonic() < end:
        time.sleep(0.01)
    assert admission.running == 0 and site.counts() == {}


def test_the_opt_out_header_is_not_counted(engine, monkeypatch):
    site = Site(engine, monkeypatch)
    assert site.search(headers={"X-NameLeaf-No-Count": "1"}).status_code == 200
    assert site.counts() == {} and len(site.app.state.pick_dedupe) == 0


def test_direct_calls_are_not_counted(engine, monkeypatch):
    # The eval harnesses call the route as a function, against master.
    site = Site(engine, monkeypatch)
    with Session(bind=engine) as db:
        route.explore_v2(ExploreV2Request(selectedSenseIds=[SENSE], width=1),
                         db=db, policy=site.app.state.search_policy)
    assert site.counts() == {}


def test_nothing_is_counted_when_switched_off(engine, monkeypatch):
    site = Site(engine, monkeypatch, ranking_stats_write=False)
    assert site.search().status_code == 200
    assert site.counts() == {} and site.app.state.pick_dedupe is None


def test_a_database_error_never_fails_the_search(engine, monkeypatch, caplog):
    site = Site(engine, monkeypatch)
    with Session(bind=engine) as s:             # a real SQLAlchemy error
        SenseSelectionStat.__table__.drop(s.connection())
        s.commit()
    with caplog.at_level(logging.INFO):
        r = site.search(senses=(SENSE,), queryText="zyzzyva")
        assert r.status_code == 200
        # A second failure: the error names the id in its parameters.
        assert site.search(senses=(GHOST,), queryText="zyzzyva").status_code == 200
    assert "could not count a pick (OperationalError)" in caplog.text
    assert "zyzzyva" not in caplog.text and str(GHOST) not in caplog.text
    assert "192.0.2.1" not in caplog.text
    # Unmarked, so the same visitor's next pick counts.
    assert len(site.app.state.pick_dedupe) == 0
    Base.metadata.create_all(engine)
    site.search()
    assert site.counts() == {SENSE: 1}


def test_expired_codes_are_removed_without_another_pick(engine, monkeypatch):
    monkeypatch.setattr(pick_dedupe, "PURGE_EVERY_SECONDS", 0.02)
    site = Site(engine, monkeypatch)
    clock = Clock()
    dedupe = site.app.state.pick_dedupe
    dedupe._clock = clock
    with TestClient(site.app):                  # runs the lifespan
        site.search()
        assert len(dedupe) == 1
        clock.now += DAY
        end = time.monotonic() + 3
        while len(dedupe) and time.monotonic() < end:
            time.sleep(0.01)
        assert len(dedupe) == 0
