"""The terminal UI (`supersprint.py tui`): the message without Textual, the drop rule for narrow
terminals, the worker that uses the session, and one Textual pilot run. The pilot test needs
Textual and is skipped without it:

    python3 -m unittest discover -s tests
    uv run --with textual python3 -m unittest tests.test_tui
"""

from __future__ import annotations

import importlib.util
import io
import json
import shutil
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.stdin = io.StringIO("")
import runcase  # noqa: E402
import screens  # noqa: E402
import supersprint as al  # noqa: E402
import tui  # noqa: E402
from runcase import fixture, ms, stream_log  # noqa: E402

HAS_TEXTUAL = importlib.util.find_spec("textual") is not None
TIMEOUT = 5.0


def with_usage(case: dict) -> dict:
    """The fixture with every cell that can drop: the run's tokens and cost, a step's tokens and
    cost, an agent's model and context bar."""
    log = stream_log("claude -p --output-format stream-json --verbose", [
        {"type": "system", "subtype": "init", "model": "claude-opus-5-5"},
        {"type": "assistant", "message": {"model": "claude-opus-5-5", "role": "assistant",
                                          "content": [{"type": "tool_use", "id": "t0", "name": "Bash",
                                                       "input": {"command": "pytest -k runs -q"}}],
                                          "usage": {"input_tokens": 4, "cache_creation_input_tokens": 20000,
                                                    "cache_read_input_tokens": 600000, "output_tokens": 20}}}])
    case["files"]["824.review-spec.log"] = "2026-10-27T11:39:59"
    case["contents"]["824.review-spec.log"] = log
    case["contents"]["824.implement.json"] = json.dumps(
        {"usage": {"tool": "claude", "inputTokens": 30000, "outputTokens": 10000, "costUsd": 0.25}})
    return case


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        zone = runcase.pinned_utc()
        zone.__enter__()
        self.addCleanup(zone.__exit__, None, None, None)

    def session(self, case: dict | None = None) -> screens.Session:
        case = case or fixture()
        self.state = runcase.materialize(case, self.tmp).parent.parent
        self.now = ms(case["now"])
        self.calls: list[list[str]] = []
        cli = lambda argv: (self.calls.append(list(argv)), (0, "", ""))[1]  # noqa: E731 - records each CLI call
        return screens.Session(self.state, lambda: self.now, cli,
                               screens.RunReader(self.state, alive=lambda pid: True, git=runcase.fake_git))


class MissingTextualTest(Base):
    def test_without_textual_it_names_both_ways_to_run_it_and_serve(self):
        self.session()
        with mock.patch.dict(sys.modules, {"textual": None}), \
                mock.patch.object(tui, "run", side_effect=AssertionError("started the app")), \
                self.assertRaises(SystemExit) as stop, redirect_stdout(io.StringIO()):
            al.main(["--config", str(self.state / "config.json"), "tui"])
        message = str(stop.exception.code)
        self.assertEqual(message, tui.MISSING_TEXTUAL)
        self.assertIn("uv run --with textual", message)
        self.assertIn("pip install textual", message)
        self.assertIn("serve", message)
        self.assertIn(str(tui.SCRIPT), message)

    def test_another_missing_module_is_not_mistaken_for_textual(self):
        error = ImportError("No module named 'textualish'", name="textualish")
        with mock.patch("builtins.__import__", side_effect=error), self.assertRaises(ImportError):
            tui.require_textual()


class FitTest(Base):
    def setUp(self):
        super().setUp()
        session = self.session(with_usage(fixture()))
        self.screen = session.screen()
        self.lines = tui.screen_lines(self.screen)
        self.names = [f"{t['ref']} {t['name']}" for t in session.snap["tickets"]]
        self.assertEqual(len(self.names), 4)

    def test_the_fixture_has_every_drop_level(self):
        drops = {c.get("drop") for line in self.lines for c in line}
        self.assertTrue({1, 2, 3, 4} <= drops, drops)

    def test_narrowing_drops_cost_then_tokens_then_context_then_model_before_cutting_names(self):
        seen = []
        for width in range(220, 20, -1):
            level, fitted = tui.fit(self.lines, width)
            seen.append(level)
            for before, after in zip(self.lines, fitted):
                # one level for the whole screen: what it drops is gone from every row, the rest stays
                self.assertFalse([c for c in after if c.get("drop") and c["drop"] <= level], (width, level))
                kept = tui.shown(before, level)
                if tui.line_width(kept) <= width:
                    self.assertEqual(after, kept)
                self.assertLessEqual(tui.line_width(after), width)
            if level < tui.LEVELS[-1]:
                text = "\n".join(screens.text_of(line) for line in fitted)
                for name in self.names:
                    self.assertIn(name, text, f"a name was cut at {width} columns with cells left to drop")
            if level:  # the lowest level that fits: one level less leaves a line too wide that could shrink
                self.assertNotEqual(tui.drop_level(self.lines, width), level - 1)
                lower = tui.LEVELS[tui.LEVELS.index(level) - 1]
                self.assertTrue(any(width < tui.line_width(line, lower) != tui.line_width(line, tui.LEVELS[-1])
                                    for line in self.lines), (width, level))
        self.assertEqual(seen, sorted(seen), "a narrower terminal never shows more")
        # here the widest line is an agent's, which only the context bar shortens: 1 and 2 would not help
        self.assertEqual(sorted(set(seen)), [0, 3, 4])

    def test_the_levels_go_cost_tokens_context_model(self):
        row = [{"text": "#1 name"}, {"text": " · m", "drop": 4}, {"text": " · ctx", "drop": 3},
               {"text": " · tok", "drop": 2}, {"text": " · $1", "drop": 1}]
        full = tui.line_width(row)
        texts = [screens.text_of(tui.fit([row], w)[1][0]) for w in (full, full - 1, full - 6, full - 12, full - 18)]
        self.assertEqual(texts, ["#1 name · m · ctx · tok · $1", "#1 name · m · ctx · tok", "#1 name · m · ctx",
                                 "#1 name · m", "#1 name"])
        self.assertEqual(screens.text_of(tui.fit([row], 5)[1][0]), "#1 n…")  # the name is cut last

    def test_a_line_dropping_cannot_shorten_does_not_drop_the_rest(self):
        long = [{"text": "x" * 300}]
        level, fitted = tui.fit([long, [{"text": "a"}, {"text": " · $1", "drop": 1}]], 80)
        self.assertEqual(level, 0)
        self.assertEqual(screens.text_of(fitted[0]), "x" * 79 + "…")
        self.assertEqual(screens.text_of(fitted[1]), "a · $1")

    def test_a_cut_keeps_the_tone_of_the_cell_it_ends_in(self):
        cells = [{"text": "#824", "bold": True}, {"text": " a long name", "tone": "dim"}]
        self.assertEqual(tui.cut(cells, 8), [{"text": "#824", "bold": True}, {"text": " a …", "tone": "dim"}])


class KeysTest(unittest.TestCase):
    def test_textual_names_become_the_sessions(self):
        self.assertEqual(tui.translate("enter", "\r"), "Enter")
        self.assertEqual(tui.translate("escape", "\x1b"), "Escape")
        self.assertEqual(tui.translate("down", None), "ArrowDown")
        self.assertEqual(tui.translate("up", None), "ArrowUp")
        self.assertEqual(tui.translate("tab", "\t"), "Tab")
        self.assertEqual(tui.translate("shift+tab", None), "Shift+Tab")
        for key, char in (("j", "j"), ("question_mark", "?"), ("slash", "/"), ("1", "1"), ("x", "x")):
            self.assertEqual(tui.translate(key, char), char)
        self.assertIsNone(tui.translate("ctrl+j", "\n"))
        self.assertIsNone(tui.translate("f5", None))

    def test_they_are_the_keys_the_session_knows(self):
        self.assertIn(tui.translate("enter", "\r"), screens.OPEN)
        self.assertIn(tui.translate("escape", "\x1b"), screens.ESCAPE)
        self.assertIn(tui.translate("down", None), screens.DOWN)
        self.assertIn(tui.translate("up", None), screens.UP)
        self.assertIn(tui.translate("shift+tab", None), screens.UP)


class FakeSession:
    def __init__(self):
        self.done: list[tuple] = []
        self.changes = False
        self.live = True

    def screen(self):
        return {"live": self.live, "n": len(self.done)}

    def press(self, key):
        self.done.append(("key", key))

    def set_filter(self, text, done):
        self.done.append(("filter", text, done))

    def refresh(self):
        self.done.append(("tick",))
        if self.changes == "boom":
            raise OSError("disk gone")
        return bool(self.changes)


class DriverTest(unittest.TestCase):
    def test_keys_and_the_filter_reach_the_session_in_order_and_each_shows_a_screen(self):
        s, shown = FakeSession(), []
        d = tui.Driver(s, shown.append)
        for op in (lambda: d.key("j"), lambda: d.filter("82", False), lambda: d.key("Enter")):
            op()
        d.start()
        self.addCleanup(d.stop)
        deadline = time.monotonic() + TIMEOUT
        while len(shown) < 3 and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual([x for x in s.done if x[0] != "tick"], [("key", "j"), ("filter", "82", False), ("key", "Enter")])
        self.assertEqual(len(shown), 3)

    def test_a_refresh_shows_only_what_changed_and_follows_the_live_cadence(self):
        s, shown = FakeSession(), []
        with mock.patch.object(tui.dashboard, "LIVE_EVERY", 0.02), mock.patch.object(tui.dashboard, "IDLE_EVERY", 0.02):
            d = tui.Driver(s, shown.append)
            d.start()
            self.addCleanup(d.stop)
            time.sleep(0.2)
            self.assertGreater(s.done.count(("tick",)), 1)
            self.assertEqual(shown, [])
            s.changes = True
            time.sleep(0.1)
            self.assertTrue(shown)
        self.assertEqual(tui.cadence({"live": True}), tui.dashboard.LIVE_EVERY)
        self.assertEqual(tui.cadence({"live": False}), tui.dashboard.IDLE_EVERY)

    def test_a_failing_refresh_is_reported_and_the_thread_carries_on(self):
        s, failed, shown = FakeSession(), [], []
        s.changes = "boom"
        with mock.patch.object(tui.dashboard, "LIVE_EVERY", 0.01):
            d = tui.Driver(s, shown.append, failed.append)
            d.start()
            self.addCleanup(d.stop)
            time.sleep(0.1)
            d.key("j")
            deadline = time.monotonic() + TIMEOUT
            while not shown and time.monotonic() < deadline:
                time.sleep(0.01)
        self.assertIn("OSError: disk gone", failed)
        self.assertIn(("key", "j"), s.done)

    def test_a_screen_that_will_not_draw_is_reported_and_the_thread_carries_on(self):
        s, failed, drawn = FakeSession(), [], []

        def show(screen):
            drawn.append(screen)
            if len(drawn) == 1:
                raise ValueError("bad cell")
        d = tui.Driver(s, show, failed.append)
        d.start()
        self.addCleanup(d.stop)
        d.key("j")
        d.key("k")
        deadline = time.monotonic() + TIMEOUT
        while len(drawn) < 2 and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(failed, ["ValueError: bad cell"])
        self.assertEqual(len(drawn), 2)

    def test_stop_ends_the_thread(self):
        d = tui.Driver(FakeSession(), lambda screen: None)
        d.start()
        d.stop()
        d.thread.join(TIMEOUT)
        self.assertFalse(d.thread.is_alive())


@unittest.skipUnless(HAS_TEXTUAL, "needs Textual: uv run --with textual python3 -m unittest tests.test_tui")
class PilotTest(Base, unittest.IsolatedAsyncioTestCase):
    async def until(self, pilot, done, what: str) -> None:
        deadline = time.monotonic() + TIMEOUT
        while not done():
            if time.monotonic() > deadline:
                self.fail(f"timed out waiting for {what}")
            await pilot.pause(0.02)

    async def test_j_and_enter_open_the_ticket_and_the_filter_takes_typing(self):
        session = self.session()
        app = tui.make_app(session)
        async with app.run_test(size=(120, 40)) as pilot:
            self.assertEqual(app.title_text, session.screen()["title"])
            await pilot.press("j")
            await self.until(pilot, lambda: session.screen()["focus"] == "t:824", "the focus on #824")
            await pilot.press("enter")
            await self.until(pilot, lambda: session.kind() == "ticket", "the ticket screen")
            await self.until(pilot, lambda: app.title_text == session.screen()["title"], "its title drawn")
            self.assertIn("#824", app.title_text)

            await pilot.press("escape")
            await self.until(pilot, lambda: session.kind() == "run", "back on the run")
            await pilot.press("slash")
            await self.until(pilot, lambda: app.focused is not None, "the filter field")
            await pilot.press("8", "2", "5", "backspace")
            await self.until(pilot, lambda: session.filter == "82", "the typed filter")
            await pilot.press("enter")
            await self.until(pilot, lambda: not session.filtering and session.filter == "82", "the filter kept")
            self.assertIsNone(app.focused)
            self.assertEqual(self.calls, [])  # nothing ran a command

    async def test_new_rows_keep_the_scroll_and_another_place_starts_at_the_top(self):
        session = self.session()
        app = tui.make_app(session)
        async with app.run_test(size=(80, 12)) as pilot:
            main = app.screen.query_one("#main")
            await self.until(pilot, lambda: main.max_scroll_y > 0, "the rows laid out")
            await pilot.press("end")
            await self.until(pilot, lambda: main.scroll_y > 0, "the main area scrolled")
            bottom = main.scroll_y
            more = json.loads(json.dumps(session.screen()))
            more["sections"][-1]["rows"].insert(0, {"key": "l:new", "cells": [{"text": "a new log line"}],
                                                   "children": [], "focusable": False, "link": None, "actions": []})
            app.draw(more)
            await pilot.pause(0.1)
            self.assertGreaterEqual(main.scroll_y, bottom - 1)
            elsewhere = json.loads(json.dumps(more))
            elsewhere["location"] = "somewhere/else"
            elsewhere["sections"][-1]["rows"].pop(0)
            app.draw(elsewhere)
            await pilot.pause(0.1)
            self.assertEqual(main.scroll_y, 0)

    async def test_rows_get_the_width_they_were_fitted_for_with_or_without_a_scrollbar(self):
        session = self.session()
        for size, count in (((80, 20), 3), ((80, 20), 60), ((130, 20), 60)):
            app = tui.make_app(session)
            async with app.run_test(size=size) as pilot:
                screen = json.loads(json.dumps(session.screen()))
                screen["header"] = []
                width = size[0] - (tui.ASIDE_WIDTH if size[0] >= tui.WIDE else 0) - 4  # padding 2, scrollbar 2
                cost = {"text": " · $0.25", "drop": screens.DROP_COST}
                row = lambda i, name: {"key": f"t:{820 + i}", "cells": [{"text": name}, cost],  # noqa: E731
                                       "children": [], "focusable": True, "link": None, "actions": []}
                pad = width - tui.line_width(tui.row_line(row(0, "#820 "), 0, None))
                rows = [row(i, "#820 " + "n" * pad) for i in range(count)]  # exactly the main area's width
                screen["sections"] = [{"key": "many", "title": "", "rows": rows}]
                screen["aside"] = [{"key": "side", "title": "", "rows": rows}]
                app.draw(screen)
                await pilot.pause(0.1)
                self.assertEqual(app.screen.query_one("#main").scrollbars_enabled[0], count > 3)
                for box in ("main", "aside"):
                    for _, data, widget in app.drawn[box]:
                        self.assertEqual(widget.content_size.width, json.loads(data)["width"], (size, count, box))
                first = json.loads(app.drawn["main"][0][1])
                self.assertEqual((first["level"], first["width"]), (0, width), (size, count))
                self.assertTrue(str(app.drawn["main"][0][2].render()).endswith("$0.25"), (size, count))

    async def test_tab_moves_the_focus_not_the_widgets(self):
        session = self.session()
        app = tui.make_app(session)
        async with app.run_test(size=(80, 30)) as pilot:
            await pilot.press("tab", "tab")
            await self.until(pilot, lambda: session.screen()["focus"] == "a:824:review-correctness", "the second row")
            self.assertIsNone(app.focused)


if __name__ == "__main__":
    unittest.main()
