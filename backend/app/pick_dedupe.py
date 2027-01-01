"""Counts one visitor's repeat picks of a meaning once per window.

Without this, one person could search five times and move a meaning to the
top of the dropdown (SELECTION_TIER_MIN). Used only by POST /explore-v2's
_count_pick, in the one uvicorn worker; a restart clears it, which is accepted.

PRIVACY: the address is never stored or logged. Entries are keyed hashes of
(visitor, sense id), and the random key lives only in this process. The
privacy page says they are kept for up to 24 hours, so expired ones are also
dropped on a timer (purge_loop), not only when the next pick arrives.
"""
from __future__ import annotations

import hashlib
import ipaddress
import secrets
import threading
import time
from collections import OrderedDict
from collections.abc import Callable

from app.config import Settings

MAX_ENTRIES = 50_000
PURGE_EVERY_SECONDS = 60.0
# Stands in for a missing address: all such requests count as one visitor.
NO_ADDRESS = "unknown"


def visitor_of(address: str | None) -> str:
    """The text that identifies a visitor. Never raises: anything that isn't
    an IP address is used as it is."""
    if not address:
        return NO_ADDRESS
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:   # ::ffff:1.2.3.4 is an IPv4 visitor
            return str(ip.ipv4_mapped)
        # One person can have many addresses in their /64.
        return str(ipaddress.IPv6Address(int(ip) >> 64 << 64))
    return str(ip)


class PickDedupe:
    def __init__(self, window_seconds: float, max_entries: int = MAX_ENTRIES,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.window_seconds = window_seconds
        self.max_entries = max_entries
        self._clock = clock
        self._key = secrets.token_bytes(32)
        self._lock = threading.Lock()
        # token -> when it was counted. Repeats don't refresh it, so
        # insertion order is age order.
        self._seen: OrderedDict[bytes, float] = OrderedDict()

    @classmethod
    def from_settings(cls, cfg: Settings) -> PickDedupe | None:
        """None when nothing is counted, or when every search should count."""
        if not cfg.ranking_stats_write_on or cfg.ranking_stats_repeat_hours == 0:
            return None
        return cls(cfg.ranking_stats_repeat_hours * 3600)

    def __len__(self) -> int:
        with self._lock:
            return len(self._seen)

    def _token(self, address: str | None, sense_id: int) -> bytes:
        text = f"{sense_id}|{visitor_of(address)}"
        return hashlib.blake2b(text.encode("utf-8", "surrogatepass"),
                               key=self._key, digest_size=16).digest()

    def _drop_expired(self) -> None:
        """Called with the lock held."""
        cutoff = self._clock() - self.window_seconds
        while self._seen and next(iter(self._seen.values())) <= cutoff:
            self._seen.popitem(last=False)

    def claim(self, address: str | None, sense_id: int) -> bytes | None:
        """Mark this pick and return its token, or None if it is a repeat."""
        token = self._token(address, sense_id)
        with self._lock:
            self._drop_expired()
            if token in self._seen:
                return None
            while len(self._seen) >= self.max_entries:
                self._seen.popitem(last=False)
            self._seen[token] = self._clock()
            return token

    def release(self, token: bytes) -> None:
        """Unmark a pick whose count could not be written."""
        with self._lock:
            self._seen.pop(token, None)

    def purge(self) -> None:
        with self._lock:
            self._drop_expired()

    def purge_loop(self, stop: threading.Event) -> None:
        while not stop.wait(PURGE_EVERY_SECONDS):
            self.purge()
