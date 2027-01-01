"""Error reporting (publishing Stage 3g). A no-op unless SENTRY_DSN is set."""
from __future__ import annotations

import json
import re
from typing import Any

from app.config import Settings

# services/root_llm.py sends the Gemini key as a ?key= query parameter, and
# httpx error messages include the full URL. Any event or breadcrumb that
# captured that URL would ship the key to Sentry, so every key= value is
# scrubbed before anything leaves the process.
_KEY_PARAM = re.compile(r"(?i)((?:\?|&|%3F|%26)key=)[^&\s\"'#\\]+")


def scrub_event(event: dict[str, Any], hint: dict[str, Any] | None = None) -> dict[str, Any] | None:
    try:
        return json.loads(_KEY_PARAM.sub(r"\1[scrubbed]", json.dumps(event, default=str)))
    except Exception:
        return None  # drop the event rather than risk sending an unscrubbed one


# Normal "the server is busy" replies (search_admission.py), not faults. One
# burst of searches would send many and use up the free monthly allowance.
# search_timeout is still reported: a search that hits it needs a look.
_EXPECTED_CODES = {"search_queue_full", "search_queue_timeout", "large_search_busy"}


def before_send(event: dict[str, Any], hint: dict[str, Any]) -> dict[str, Any] | None:
    error = (hint.get("exc_info") or (None, None, None))[1]
    detail = getattr(error, "detail", None)
    if isinstance(detail, dict) and detail.get("code") in _EXPECTED_CODES:
        return None
    return scrub_event(event, hint)


def init_sentry(cfg: Settings) -> bool:
    if not cfg.sentry_dsn:
        return False
    import sentry_sdk

    sentry_sdk.init(
        dsn=cfg.sentry_dsn,
        environment=cfg.app_env,
        send_default_pii=False,
        # Local variables include the request, and with it the visitor's IP
        # address. The privacy page says reports don't contain it (E3).
        include_local_variables=False,
        traces_sample_rate=0.0,
        before_send=before_send,
        before_breadcrumb=scrub_event,
    )
    return True
