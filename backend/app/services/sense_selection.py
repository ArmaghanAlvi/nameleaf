from __future__ import annotations

from collections.abc import Iterable

from sqlalchemy import func, literal, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from app.models.semantic import (
    Sense,
    SenseSelectionStat,
)


SenseSearchKey = int


def sense_search_key_for_sense(sense: Sense) -> SenseSearchKey:
    """
    A sense_id uniquely represents language + lemma + exact meaning.
    """
    return sense.id


def record_sense_selection(db: Session, *, sense_id: int) -> None:
    """Add one pick, as a single statement: overlapping first picks can't
    collide, and overlapping later ones can't lose a count. Selecting from
    `senses` means an id that doesn't exist stores nothing.

    Only totals are kept. SenseSelectionEvent rows are no longer written (they
    held the typed word); the table stays, as dropping it needs a migration.
    """
    insert = {"postgresql": postgresql.insert,
              "sqlite": sqlite.insert}[db.get_bind().dialect.name]
    stmt = insert(SenseSelectionStat).from_select(
        ["sense_id", "selection_count", "last_selected_at"],
        select(Sense.id, literal(1), func.now()).where(Sense.id == sense_id),
    )
    db.execute(stmt.on_conflict_do_update(
        index_elements=[SenseSelectionStat.sense_id],
        set_={"selection_count": SenseSelectionStat.selection_count + 1,
              "last_selected_at": stmt.excluded.last_selected_at},
    ))


def get_sense_selection_counts_for_senses(
    db: Session,
    *,
    senses: Iterable[Sense],
) -> dict[SenseSearchKey, int]:
    sense_ids = {
        sense.id
        for sense in senses
    }

    if not sense_ids:
        return {}

    rows = db.scalars(
        select(SenseSelectionStat).where(
            SenseSelectionStat.sense_id.in_(sense_ids)
        )
    ).all()

    return {
        row.sense_id: row.selection_count
        for row in rows
    }