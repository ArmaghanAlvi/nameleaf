"""
Send pinned meanings to the live site after one is saved in the admin page.

Runs `scripts/server-ops.sh pins --saved <sense id>` and turns its exit code
into a SyncResult. Only `make admin`, which the user starts, sets
NAMELEAF_SEND_PINS=1; without it nothing here starts a process.
"""
from __future__ import annotations

import os
import re
import signal
import subprocess
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SEND_VARIABLE = "NAMELEAF_SEND_PINS"
TIMEOUT_SECONDS = 90

# Exit codes of `server-ops.sh pins --saved`.
_OTHER_DIFFERENCES = 10
_NEEDS_PASSPHRASE = 11

_FINGERPRINT = re.compile(r"^fingerprint ([0-9a-f]{64})$", re.M)


@dataclass(frozen=True)
class SyncResult:
    status: str  # "live", "confirm" or "failed"
    message: str = ""  # failed: the reason; confirm: the differences
    fingerprint: str | None = None  # confirm: identifies those differences


def sending_enabled() -> bool:
    return os.environ.get(SEND_VARIABLE) == "1"


def sync_pins(sense_id: int, *, confirmed: str | None = None) -> SyncResult:
    """Make the live site's pins equal this Mac's, if `sense_id` is the only
    difference, or if the differences are still the `confirmed` ones."""
    if not sending_enabled():
        return SyncResult("failed", "Sending is off: start the page with `make admin`.")

    env = {k: v for k, v in os.environ.items() if k != "PINS_CONFIRMED"}
    env["SSH_ASKPASS_REQUIRE"] = "never"  # no password window
    if confirmed is not None:
        if not re.fullmatch(r"[0-9a-f]{64}", confirmed):
            raise ValueError("not a fingerprint")
        env["PINS_CONFIRMED"] = confirmed

    try:
        process = subprocess.Popen(
            ["bash", "scripts/server-ops.sh", "pins", "--saved", str(int(sense_id))],
            cwd=ROOT,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            start_new_session=True,  # no terminal to ask on, and one group to stop
        )
    except OSError as exc:
        return SyncResult("failed", f"The send could not start: {exc}")

    try:
        out, err = process.communicate(timeout=TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        return SyncResult(
            "failed",
            f"No answer after {TIMEOUT_SECONDS} seconds, so it was stopped. The pin may "
            "still have arrived: Try again checks first.",
        )
    finally:
        _stop_group(process)

    if process.returncode == 0:
        return SyncResult("live")
    if process.returncode == _NEEDS_PASSPHRASE:
        return SyncResult(
            "failed",
            "The SSH key needs its passphrase. Run `make status` once in a terminal, then try again.",
        )
    found = _FINGERPRINT.search(out)
    if process.returncode == _OTHER_DIFFERENCES and found:
        return SyncResult("confirm", out[: found.start()].strip(), found[1])
    reason = "\n".join(err.strip().splitlines()[-6:])
    return SyncResult("failed", reason or f"The send stopped with exit code {process.returncode}.")


def _stop_group(process: subprocess.Popen[str]) -> None:
    """After a timeout (or an interruption), stop the command and everything it
    started, the SSH connection included."""
    if process.returncode is not None:
        return
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.communicate()
