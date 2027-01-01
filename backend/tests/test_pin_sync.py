"""
app/admin/pin_sync.py: running the pin sync and reading its result.

ROOT points at a temp folder whose scripts/server-ops.sh is a stub, so nothing
here can reach a server. The real script's side is in test_makefile.py.
"""
from __future__ import annotations

import os
import time
from pathlib import Path

import pytest

from app.admin import pin_sync

SEEN = "a1" * 32


@pytest.fixture
def stub(tmp_path, monkeypatch):
    """stub(body) writes the stand-in script. It logs its arguments and the
    variables that matter, then runs `body`."""
    monkeypatch.setattr(pin_sync, "ROOT", tmp_path)
    monkeypatch.setenv(pin_sync.SEND_VARIABLE, "1")
    (tmp_path / "scripts").mkdir()

    def write(body: str) -> Path:
        (tmp_path / "scripts/server-ops.sh").write_text(
            'echo "$#|$*|${PINS_CONFIRMED-unset}|$SSH_ASKPASS_REQUIRE" >> calls\n' + body + "\n")
        return tmp_path / "calls"

    return write


@pytest.mark.parametrize("value", [None, "", "0", "yes"])
def test_nothing_runs_unless_make_admin_turned_sending_on(stub, monkeypatch, value):
    calls = stub("exit 0")
    if value is None:
        monkeypatch.delenv(pin_sync.SEND_VARIABLE)
    else:
        monkeypatch.setenv(pin_sync.SEND_VARIABLE, value)
    result = pin_sync.sync_pins(5)
    assert result.status == "failed" and "make admin" in result.message
    assert not calls.exists()


def test_the_sense_id_is_the_only_value_passed(stub, monkeypatch):
    monkeypatch.setenv("PINS_CONFIRMED", "left over from somewhere")
    calls = stub("read -r line && exit 9; exit 0")  # no input to read
    assert pin_sync.sync_pins(23466) == pin_sync.SyncResult("live")
    assert calls.read_text() == "3|pins --saved 23466|unset|never\n"
    assert pin_sync.sync_pins(23466, confirmed=SEEN).status == "live"
    assert calls.read_text().splitlines()[1] == f"3|pins --saved 23466|{SEEN}|never"


@pytest.mark.parametrize("sense,confirmed", [("5; id", None), ("--x", None), (5, "x"), (5, SEEN + "\n")])
def test_anything_else_is_refused(stub, sense, confirmed):
    calls = stub("exit 0")
    with pytest.raises(ValueError):
        pin_sync.sync_pins(sense, confirmed=confirmed)
    assert not calls.exists()


def test_other_differences_come_back_with_their_fingerprint(stub):
    stub(f"echo 'The pins differ:'; echo '  add x'; echo 'fingerprint {SEEN}'; exit 10")
    assert pin_sync.sync_pins(5) == pin_sync.SyncResult("confirm", "The pins differ:\n  add x", SEEN)


@pytest.mark.parametrize("body,reason", [
    ("exit 11", "make status"),
    ("echo 'ERROR: deploy first' >&2; exit 2", "ERROR: deploy first"),
    ("exit 7", "exit code 7"),
    ("echo 'no fingerprint'; exit 10", "exit code 10"),
    (f"echo 'fingerprint {SEEN}'; exit 2", "exit code 2"),
])
def test_failures_give_a_reason(stub, body, reason):
    stub(body)
    result = pin_sync.sync_pins(5)
    assert result.status == "failed" and reason in result.message


def running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_a_timeout_stops_everything_that_was_started(stub, monkeypatch, tmp_path):
    assert pin_sync.TIMEOUT_SECONDS == 90
    monkeypatch.setattr(pin_sync, "TIMEOUT_SECONDS", 1)
    stub("sleep 60 & echo $! > child; wait")
    started = time.monotonic()
    result = pin_sync.sync_pins(5)
    assert time.monotonic() - started < 20
    assert result.status == "failed" and "may still have arrived" in result.message
    child = int((tmp_path / "child").read_text())
    for _ in range(50):
        if not running(child):
            break
        time.sleep(0.1)
    assert not running(child)
