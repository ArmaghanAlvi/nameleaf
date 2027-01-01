"""Helper for rehearse_restore_live.sh: the counting half of the rehearsal.

    REHEARSAL_URL=postgresql+psycopg://...@127.0.0.1:<port>/<db> \\
        python scripts/rehearse_counting.py setup|picks

setup  creates the app's tables and one meaning (as the superuser).
picks  runs overlapping picks through the real record_sense_selection, as
       nameleaf_app, and fails unless every one is counted.

Only for the throwaway container that script creates: it refuses any host but
127.0.0.1, the master database's port, and any other database name.
"""
from __future__ import annotations

import os
import sys
import threading
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

MASTER_PORT = 5433
PICKS = 40
SENSE_ID = 1

url = make_url(os.environ["REHEARSAL_URL"])
if (url.host != "127.0.0.1" or url.port in (None, MASTER_PORT)
        or url.database != "name_generator_rehearsal"):
    sys.exit("refusing: not the throwaway rehearsal database")
# Before any app import, so nothing can fall back to backend/.env.
os.environ["DATABASE_URL"] = os.environ["REHEARSAL_URL"]
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

import app.models  # noqa: E402, F401
from app.db.base import Base  # noqa: E402
from app.models.generated_name import Language  # noqa: E402
from app.models.semantic import (  # noqa: E402
    Lexeme, Sense, SenseSelectionStat, Source,
)
from app.services.sense_selection import record_sense_selection  # noqa: E402


def setup(engine) -> None:
    with engine.begin() as c:
        c.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        c.execute(text("CREATE SCHEMA live"))
    Base.metadata.create_all(engine)
    with Session(engine) as s:
        src = Source(name="t", source_type="t")
        en = Language(name="English", code="en", script="Latn")
        s.add_all([src, en])
        s.flush()
        lx = Lexeme(language_id=en.id, lemma="brave", normalized_lemma="brave",
                    part_of_speech="adj", source_id=src.id,
                    source_entry_id="e", raw_entry={})
        s.add(lx)
        s.flush()
        s.add(Sense(id=SENSE_ID, lexeme_id=lx.id, source_id=src.id,
                    source_locator="e:0", sense_index=0, definition="d"))
        s.commit()


def overlapping_picks(engine) -> list[str]:
    barrier = threading.Barrier(PICKS)
    errors: list[str] = []

    def pick() -> None:
        try:
            with Session(engine) as s:
                s.connection()
                barrier.wait(30)
                record_sense_selection(s, sense_id=SENSE_ID)
                s.commit()
        except Exception as exc:
            errors.append(type(exc).__name__)

    threads = [threading.Thread(target=pick) for _ in range(PICKS)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    return errors


def picks(engine) -> None:
    for label, expected in (("first-ever", PICKS), ("already counted", 2 * PICKS)):
        errors = overlapping_picks(engine)
        with Session(engine) as s:
            stat = s.get(SenseSelectionStat, SENSE_ID)
            count = stat.selection_count if stat else 0
        print(f"{PICKS} overlapping picks, {label}: errors={len(errors)} "
              f"count={count} expected={expected}")
        if errors or count != expected:
            sys.exit(f"FAIL: {sorted(set(errors))}")
    with Session(engine) as s:
        record_sense_selection(s, sense_id=999_999)
        s.commit()
        if s.get(SenseSelectionStat, 999_999) is not None:
            sys.exit("FAIL: a made-up id was stored")
    print("made-up id: stored nothing")


if __name__ == "__main__":
    step = {"setup": setup, "picks": picks}[sys.argv[1]]
    db = create_engine(url, pool_size=PICKS, connect_args={"connect_timeout": 10})
    step(db)
    db.dispose()
