"""In-memory cache of finished POST /explore-v2 responses (post-launch, Ticket B).

OFF by default everywhere (RESULT_CACHE_ENABLED); off means the route runs
exactly the code it ran before. Design: notes/post_launch/RESULT_CACHE_PLAN.md.

WHAT IS STORED: the final response JSON, name cards included, compressed. A
hit returns the very bytes the first response sent. For a fixed dictionary a
search is deterministic, and in production the dictionary changes only with a
publish, which restarts the backend, so a restart is the only invalidation.

THE KEY is every request field that changes the result (KEY_FIELDS); fields
left out are listed with a reason (NOT_IN_KEY). tests/test_result_cache.py
fails if a request field is in neither. Keys are hashed because clients can
send arbitrarily long lists and the memory cap must hold regardless.

SINGLE-FLIGHT: identical searches at once run once. The first request leads
and the others wait on its Flight, taking no search slot. They share its
outcome, success or failure; a failure is never stored. A leader's 504 is not
an outcome: its search is still running (search_admission's keep-the-slot
rule) and the SEARCH thread ends the flight, so the result survives the 504.

PRIVACY: nothing here may log words, sense ids or keys.
"""
from __future__ import annotations

import copy
import hashlib
import json
import threading
import zlib
from collections import OrderedDict
from collections.abc import Callable

from fastapi import HTTPException, Request

from app.config import Settings
from app.schemas.explore_v2 import ExploreV2Request
from app.search_admission import SearchPolicy, SearchTimeout, search_error

KEY_FIELDS: tuple[str, ...] = (
    "selectedSenseIds",     # in order: the first roots the trees, all are echoed
    "languageCodes",        # as a set; None (legacy path) differs from any list
    "width",                # EFFECTIVE width, see NOT_IN_KEY["expansionCount"]
    "depth",
    "minLength",
    "maxLength",
    "language",
    "includeOtherOrigins",  # changes which name cards are retrieved
)
NOT_IN_KEY: dict[str, str] = {
    "queryText": "only recorded with usage statistics; never affects results",
    "expansionCount": "covered by effective width, which it sets when `width` "
                      "is absent",
}

# Charged per entry on top of its compressed bytes (key, dict node, object
# headers), so many tiny entries can't outgrow the cap.
ENTRY_OVERHEAD_BYTES = 512

# Every waiter holds one of Starlette's 40 request threads for up to the
# search timeout. Unbounded, repeated identical searches could take them all
# and freeze the whole API, /ready included.
MAX_WAITERS = 16
WAITERS_FULL_RETRY_AFTER_SECONDS = 30


def result_key(request: ExploreV2Request) -> bytes:
    parts = {name: getattr(request, name) for name in KEY_FIELDS}
    parts["width"] = SearchPolicy.effective_width(
        request.width, request.expansionCount)
    if request.languageCodes is not None:
        parts["languageCodes"] = sorted(set(request.languageCodes))
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).digest()


class SharedSearchFailed(RuntimeError):
    """The identical search this request was waiting for failed (a 500)."""


def _error_for_waiter(error: BaseException) -> BaseException:
    """A fresh exception per waiter: raising one instance from several
    threads would interleave their tracebacks. A non-HTTP error is a 500 with
    a fixed body either way; its text stays out, as it can hold SQL values."""
    if isinstance(error, HTTPException):
        return HTTPException(
            status_code=error.status_code,
            detail=copy.deepcopy(error.detail),
            headers=dict(error.headers) if error.headers else None,
        )
    return SharedSearchFailed(
        f"the identical search failed with {type(error).__name__}")


class _Flight:
    """One running search and its outcome, for the requests waiting on it."""

    def __init__(self) -> None:
        self.done = threading.Event()
        self.body: bytes | None = None
        self.error: BaseException | None = None


class ResultCache:
    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        self._lock = threading.Lock()
        self._entries: OrderedDict[bytes, bytes] = OrderedDict()
        self._stored_bytes = 0
        self._flights: dict[bytes, _Flight] = {}
        self._waiters = 0

    @classmethod
    def from_settings(cls, cfg: Settings) -> ResultCache | None:
        if not cfg.result_cache_enabled:
            return None
        return cls(cfg.result_cache_max_mb * 1024 * 1024)

    # -- introspection (tests) ----------------------------------------------
    @property
    def stored_bytes(self) -> int:
        with self._lock:
            return self._stored_bytes

    @property
    def waiters(self) -> int:
        with self._lock:
            return self._waiters

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)

    # -- storage ------------------------------------------------------------
    @staticmethod
    def _cost(blob: bytes) -> int:
        return len(blob) + ENTRY_OVERHEAD_BYTES

    def _store(self, key: bytes, blob: bytes) -> None:
        """Called with the lock held."""
        cost = self._cost(blob)
        if cost > self.max_bytes:
            return
        old = self._entries.pop(key, None)
        if old is not None:
            self._stored_bytes -= self._cost(old)
        while self._stored_bytes + cost > self.max_bytes:
            _, evicted = self._entries.popitem(last=False)
            self._stored_bytes -= self._cost(evicted)
        self._entries[key] = blob
        self._stored_bytes += cost

    def _finish(self, key: bytes, flight: _Flight, body: bytes) -> None:
        blob = zlib.compress(body)
        with self._lock:
            self._store(key, blob)
            self._flights.pop(key, None)
            flight.body = body
        flight.done.set()

    def _fail(self, key: bytes, flight: _Flight, error: BaseException) -> None:
        """Idempotent: a failed search is seen by the search thread and then
        again by the request thread it is re-raised in."""
        with self._lock:
            if flight.done.is_set():
                return
            # Out of the table before anyone wakes: the next request starts a
            # new search instead of joining a dead one.
            self._flights.pop(key, None)
            flight.error = error
            flight.done.set()

    # -- the whole cached search --------------------------------------------
    def serve(
        self,
        key: bytes,
        search: Callable[[Callable[[Callable[[], bytes]], bytes]], bytes],
        *,
        wait_timeout: float | None,
    ) -> tuple[bytes, bool]:
        """-> (response JSON, whether it came without a search of our own).

        On a miss, `search(lead)` runs here. It must call `lead(compute)` on
        whichever thread does the searching: that is what saves the result
        even when this request has already given up with a 504.
        """
        with self._lock:
            blob = self._entries.get(key)
            if blob is not None:
                self._entries.move_to_end(key)
            else:
                flight = self._flights.get(key)
                leading = flight is None
                if flight is None:
                    flight = self._flights[key] = _Flight()
                elif self._waiters >= MAX_WAITERS:
                    raise search_error(
                        503, "search_queue_full",
                        "The server is busy with other searches. "
                        "Please try again in a moment.",
                        WAITERS_FULL_RETRY_AFTER_SECONDS)
                else:
                    self._waiters += 1
        if blob is not None:
            return zlib.decompress(blob), True
        if not leading:
            return self._wait(flight, wait_timeout), True

        def lead(compute: Callable[[], bytes]) -> bytes:
            try:
                body = compute()
                self._finish(key, flight, body)
            except BaseException as exc:
                self._fail(key, flight, exc)
                raise
            return body

        try:
            return search(lead), False
        except SearchTimeout:
            raise                       # still running; `lead` ends the flight
        except BaseException as exc:    # refused by admission, or failed
            self._fail(key, flight, exc)
            raise

    def _wait(self, flight: _Flight, timeout: float | None) -> bytes:
        try:
            finished = flight.done.wait(timeout)
        finally:
            with self._lock:
                self._waiters -= 1
        if not finished:
            assert timeout is not None
            raise SearchTimeout(timeout)
        if flight.error is not None:
            raise _error_for_waiter(flight.error)
        assert flight.body is not None
        return flight.body


def get_result_cache(request: Request) -> ResultCache | None:
    return request.app.state.result_cache
