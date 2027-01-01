"""
The admin page (app/review_ui/sense_admin_app.py) and saved_overrides().

The page tests run the real page against a temp SQLite file, with the send
replaced by a fake, so nothing can reach a server. They are skipped where
Streamlit isn't installed (CI); the saved_overrides test runs everywhere.
"""
from __future__ import annotations

from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.db.session
from app.admin import pin_sync
from app.admin.pin_sync import SyncResult
from app.admin.sense_admin_actions import saved_overrides, update_sense_admin_override
from app.db.base import Base
from app.models.generated_name import Language
from app.models.semantic import Lexeme, Sense, SenseAdminOverride, Source

PAGE = Path(__file__).resolve().parents[1] / "app/review_ui/sense_admin_app.py"
SEEN = "a1" * 32


def add_senses(session) -> None:
    """Two meanings of "light": 1, with everything saved, and 2, untouched."""
    source = Source(name="t", source_type="t")
    english = Language(name="English", code="en", script="Latn")
    session.add_all([source, english])
    session.flush()
    lexeme = Lexeme(language_id=english.id, lemma="light", normalized_lemma="light", part_of_speech="noun",
                    source_id=source.id, source_entry_id="e", raw_entry={})
    session.add(lexeme)
    session.flush()
    for i in (1, 2):
        session.add(Sense(id=i, lexeme_id=lexeme.id, source_id=source.id, source_locator=f"e:{i}",
                          sense_index=i, source_order=i, definition=f"Meaning {i}.", raw_sense={}))
    session.flush()
    session.add(SenseAdminOverride(sense_id=1, pinned_rank=2, label_override="Light!",
                                   definition_override="Saved text.", notes="mine"))
    session.commit()


def test_saved_overrides_returns_only_what_is_stored(db):
    add_senses(db)
    found = saved_overrides(db, sense_ids=[1, 2, 99])
    assert list(found) == [1]
    assert (found[1].label_override, found[1].definition_override, found[1].notes) == ("Light!", "Saved text.", "mine")
    assert saved_overrides(db, sense_ids=[]) == {}


class Page:
    def __init__(self, sessions, sent: list, results: list):
        from streamlit.testing.v1 import AppTest
        self.sessions, self.sent, self.results = sessions, sent, results
        self.at = AppTest.from_file(str(PAGE), default_timeout=30).run()
        self.check()

    def check(self) -> None:
        assert not self.at.exception, self.at.exception

    def click(self, key: str) -> None:
        self.at.button(key=key).click().run()
        self.check()

    def row(self, sense_id: int) -> tuple:
        with self.sessions() as s:
            o = s.get(SenseAdminOverride, sense_id)
            return o and (o.pinned_rank, o.label_override, o.definition_override, o.notes, o.is_hidden)

    def text(self) -> str:
        at = self.at
        return "\n".join(e.value for kind in (at.success, at.warning, at.info, at.code) for e in kind)

    def has(self, key: str) -> bool:
        return any(b.key == key for b in self.at.button)


@pytest.fixture
def page(tmp_path, monkeypatch):
    pytest.importorskip("streamlit")
    engine = create_engine(f"sqlite+pysqlite:///{tmp_path}/t.db").execution_options(
        schema_translate_map={"live": None})
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine)
    with sessions() as s:
        add_senses(s)
    monkeypatch.setattr(app.db.session, "SessionLocal", sessions)
    sent: list = []
    results: list = []

    def fake_sync(sense_id, *, confirmed=None):
        with sessions() as s:  # the Mac save must already be there
            sent.append((sense_id, confirmed, s.get(SenseAdminOverride, sense_id).pinned_rank))
        return results.pop(0)

    monkeypatch.setattr(pin_sync, "sync_pins", fake_sync)

    def open_page(sending: bool = True) -> Page:
        if sending:
            monkeypatch.setenv(pin_sync.SEND_VARIABLE, "1")
        else:
            monkeypatch.delenv(pin_sync.SEND_VARIABLE, raising=False)
        return Page(sessions, sent, results)

    yield open_page
    engine.dispose()


def test_saving_only_the_pin_keeps_the_saved_text_and_sends_it(page):
    p = page()
    assert p.at.text_input(key="label-1").value == "Light!"
    assert p.at.text_area(key="definition-1").value == "Saved text."
    assert p.at.text_area(key="notes-1").value == "mine"
    assert p.at.text_area(key="notes-2").value == ""
    p.results.append(SyncResult("live"))
    p.at.number_input(key="pin-1").set_value(1)
    p.click("save-1")
    assert p.row(1) == (1, "Light!", "Saved text.", "mine", False)
    assert p.sent == [(1, None, 1)]
    assert "Live" in p.text() and "not live" not in p.text()
    assert not p.has("retry-1")


def test_unpinning_is_sent_too(page):
    p = page()
    p.results.append(SyncResult("live"))
    p.at.number_input(key="pin-1").set_value(0)
    p.click("save-1")
    assert p.row(1)[0] is None and p.sent == [(1, None, None)]


@pytest.mark.parametrize("change", [
    lambda at: at.checkbox(key="hide-1").check(),
    lambda at: at.text_input(key="label-1").set_value("New"),
    lambda at: at.text_area(key="definition-1").set_value("New"),
    lambda at: at.text_area(key="notes-1").set_value("New"),
    lambda at: None,
], ids=["hide", "label", "definition", "notes", "nothing"])
def test_other_changes_are_saved_but_never_sent(page, change):
    p = page()
    change(p.at)
    p.click("save-1")
    assert p.sent == [] and p.row(1)[0] == 2
    assert "ive" not in "".join(e.value for e in p.at.success)


def test_the_stored_pin_decides_not_the_one_on_screen(page):
    """Changed elsewhere since the page was drawn: saving the old number is a change."""
    p = page()
    with p.sessions() as s:
        update_sense_admin_override(s, sense_id=1, pinned_rank=7)
    p.results.append(SyncResult("live"))
    p.click("save-1")
    assert p.sent == [(1, None, 2)]


@pytest.mark.parametrize("reason", ["ERROR: cannot reach the server", "No answer after 90 seconds"])
def test_a_failed_send_keeps_the_mac_save_and_can_be_retried(page, reason):
    p = page()
    p.results += [SyncResult("failed", reason), SyncResult("live")]
    p.at.number_input(key="pin-2").set_value(1)
    p.click("save-2")
    assert p.row(2)[0] == 1
    assert "Saved on this Mac, but not live" in p.text() and reason in p.text()
    p.click("retry-2")
    assert p.sent == [(2, None, 1), (2, None, 1)]
    assert "not live" not in p.text() and not p.has("retry-2")
    assert p.row(2)[0] == 1


def test_other_differences_wait_for_send_all(page):
    p = page()
    p.results += [SyncResult("confirm", "add brave (sense 9)", SEEN),
                  SyncResult("confirm", "add calm (sense 8)", "b2" * 32), SyncResult("live")]
    p.at.number_input(key="pin-2").set_value(1)
    p.click("save-2")
    assert "but not live" in p.text() and "add brave (sense 9)" in p.text()
    p.click("send-all-2")  # they changed meanwhile, so they are shown again
    assert "add calm (sense 8)" in p.text() and "brave" not in p.text()
    p.click("send-all-2")
    assert p.sent == [(2, None, 1), (2, SEEN, 1), (2, "b2" * 32, 1)]
    assert not p.has("send-all-2") and "not live" not in p.text()


def test_the_page_says_where_a_save_goes(page):
    assert ("Pin changes go to the live site when you save. Other changes stay on this Mac until "
            "the next publish.") in page().text()
    p = page(sending=False)
    assert "stays on this Mac" in p.text() and "make admin" in p.text()
    p.at.number_input(key="pin-2").set_value(1)
    p.click("save-2")
    assert p.row(2)[0] == 1 and p.sent == []
