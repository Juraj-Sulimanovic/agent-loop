"""The screen model: a session over a fixture state folder, with a fake clock and the real run
model. What is asserted is what a person sees: the rows' text, their tones, the focus.

    python3 -m unittest discover -s tests
"""

from __future__ import annotations

import io
import json
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.stdin = io.StringIO("")
import runcase  # noqa: E402
import screens  # noqa: E402
from runcase import fixture, ms, stream_log  # noqa: E402
from screens import text_of  # noqa: E402

RUN = runcase.RUN_ID


class Clock:
    def __init__(self, now: int):
        self.now = now

    def __call__(self) -> int:
        return self.now

    def tick(self, ms_: int = 1000) -> None:
        self.now += ms_


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        zone = runcase.pinned_utc()
        zone.__enter__()
        self.addCleanup(zone.__exit__, None, None, None)
        self.alive = True

    def session(self, case: dict | None = None, change=None, empty: bool = False) -> screens.Session:
        case = case or fixture()
        if change:
            change(case)
        self.case = case
        self.root = self.tmp / f"case{len(list(self.tmp.iterdir()))}"
        self.state = self.root / case.get("state", ".supersprint")
        if empty:
            (self.state / "runs").mkdir(parents=True)
        else:
            self.run_dir = runcase.materialize(case, self.root)
        self.clock = Clock(ms(case["now"]))
        reader = screens.RunReader(self.state, alive=lambda pid: self.alive, git=runcase.fake_git)
        return screens.Session(self.state, self.clock, run_command=None, reader=reader)

    # what the person sees
    @staticmethod
    def rows(sc: dict, section: str) -> list[dict]:
        return next(s for s in sc["sections"] if s["key"] == section)["rows"]

    @staticmethod
    def find(sc: dict, key: str) -> dict | None:
        def walk(rows):
            for r in rows:
                if r["key"] == key:
                    return r
                if (got := walk(r["children"])) is not None:
                    return got
            return None
        return walk([r for s in sc["sections"] for r in s["rows"]])

    def line(self, sc: dict, key: str) -> str:
        r = self.find(sc, key)
        self.assertIsNotNone(r, key)
        return text_of(r["cells"])


class RunScreenTest(Base):
    def test_the_header_phases_and_overall_bar(self):
        sc = self.session().screen()
        self.assertEqual(sc["shape"], "screen-1")
        self.assertEqual(sc["title"], f"run {RUN}")
        head = sc["header"][0]
        self.assertEqual(text_of(head), "running · 7m28s · default=claude review=codex")
        self.assertEqual(head[0], {"text": "running", "tone": "accent"})
        self.assertTrue(all(c.get("tone") == "dim" for c in head[1:]))
        self.assertTrue(sc["live"])
        self.assertEqual(self.line(sc, "run"), "Run 6/12 steps")
        self.assertEqual(self.find(sc, "run")["bar"], {"done": 6, "total": 12})
        phases = self.rows(sc, "phases")
        self.assertEqual([text_of(r["cells"]) for r in phases], ["Plan 3/4", "Build 2/2", "Review 1/2", "Handoff 1/2"])
        self.assertEqual([r["bar"].get("tone") for r in phases], ["accent", "ok", "accent", None])

    def test_an_active_phase_with_nothing_done_runs(self):
        sc = self.session(change=lambda f: f["run"]["tickets"].update(
            {i: {"ref": f"#{i}", "name": "n", "stage": "plan"} for i in ("824", "825", "826", "827")})).screen()
        self.assertEqual(self.find(sc, "p:Plan")["bar"], {"done": 0, "total": 4, "tone": "accent", "running": True})

    def test_ticket_rows_with_their_strip_and_agents(self):
        sc = self.session().screen()
        self.assertEqual([r["key"] for r in self.rows(sc, "tickets")], ["t:824", "t:825", "t:826", "t:827"])
        self.assertEqual(self.line(sc, "t:824"), "● #824 Show runs without reading their payload · review-correctness 2s, review-spec 2s"
                                                 " · 3 files +120 −4, 1 new · 1 fix round · high risk")
        busy = self.find(sc, "t:824")
        self.assertEqual(busy["cells"][0]["tone"], "accent")
        self.assertEqual(busy["cells"][1], {"text": "#824", "bold": True})
        self.assertEqual(busy["cells"][-1], {"text": " · high risk", "tone": "warning"})
        self.assertEqual(self.line(sc, "t:824:strip"), "✔ plan 1m08s (3 files) → ✔ implement 4m19s → ● review ●○○ 2s")
        self.assertFalse(self.find(sc, "t:824:strip")["focusable"])
        self.assertEqual([c["key"] for c in busy["children"][1:]], ["a:824:review-correctness", "a:824:review-spec"])
        self.assertEqual(self.line(sc, "a:824:review-correctness"), "├ ● review-correctness · codex · 2s")
        self.assertEqual(self.line(sc, "a:824:review-spec"), "└ ● review-spec · codex · 2s")
        self.assertEqual(self.line(sc, "t:825"), "✔ #825 Filter runs · ready")
        self.assertEqual(self.find(sc, "t:825")["cells"][0]["tone"], "ok")
        self.assertEqual(self.line(sc, "t:826"), "↷ #826 Export runs · overlaps #824 on runs.ts")
        self.assertEqual(self.line(sc, "t:827"), "⏸ #827 Archive runs · waits for #824 · 6m20s")
        self.assertEqual(self.find(sc, "t:827")["cells"][0]["tone"], "warning")
        self.assertEqual(self.line(sc, "t:827:strip"), "⏸ waited for #824 6m20s")
        self.assertEqual(text_of(self.rows(sc, "log")[-1]["cells"]), "11:39:58 #824 review-correctness (codex)")
        row = self.find(sc, "t:824")
        self.assertEqual((row["link"], row["actions"]), (None, []))

    def test_tokens_cost_model_and_context_are_cells_that_drop(self):
        claude_log = stream_log("claude -p --output-format stream-json --verbose", [
            {"type": "system", "subtype": "init", "model": "claude-opus-5-5"},
            {"type": "assistant", "message": {"model": "claude-opus-5-5", "role": "assistant",
                                              "content": [{"type": "tool_use", "id": "t0", "name": "Bash",
                                                           "input": {"command": "pytest -k runs -q"}}],
                                              "usage": {"input_tokens": 4, "cache_creation_input_tokens": 20000,
                                                        "cache_read_input_tokens": 600000, "output_tokens": 20}}}])

        def change(f):
            f["files"]["824.review-spec.log"] = "2026-10-27T11:39:59"
            f["contents"]["824.review-spec.log"] = claude_log
            f["contents"]["824.implement.json"] = json.dumps({"usage": {"tool": "claude", "inputTokens": 30000, "outputTokens": 10000, "costUsd": 0.25}})
        sc = self.session(change=change).screen()
        self.assertEqual(text_of(sc["header"][0]), "running · 7m28s · 40k tok · $0.25 · default=claude review=codex")
        self.assertEqual([c.get("drop") for c in sc["header"][0]], [None, None, 2, 1, None])
        strip = self.find(sc, "t:824:strip")["cells"]
        self.assertEqual(text_of(strip), "✔ plan 1m08s (3 files) → ✔ implement 4m19s (40k tok · $0.25) → ● review ●○○ 2s")
        shown = lambda level: "".join(c["text"] for c in strip if not c.get("drop") or c["drop"] > level)  # noqa: E731
        self.assertIn("implement 4m19s (40k tok) → ", shown(1))
        self.assertIn("implement 4m19s → ", shown(2))
        agent = self.find(sc, "a:824:review-spec")["cells"]
        self.assertEqual(text_of(agent), "└ ● review-spec · claude claude-opus-5-5 · 2s · Bash pytest -k runs -q · ctx ▓▓▓░░ 62%")
        self.assertEqual([c["text"] for c in agent if c.get("drop") == 3], [" · ctx ▓▓▓░░ 62%"])
        self.assertEqual([c["text"] for c in agent if c.get("drop") == 4], [" claude-opus-5-5"])


class LiveTest(Base):
    def test_a_new_agent_shows_after_a_refresh(self):
        s = self.session()
        self.assertIsNone(self.find(s.screen(), "a:824:handoff"))
        runcase.write_at(self.run_dir / "824.handoff.prompt.md", "x", "2026-10-27T11:40:01")
        runcase.write_at(self.run_dir / "run.json", json.dumps(self.case["run"]), "2026-10-27T11:40:01")
        self.clock.tick()
        self.assertTrue(s.refresh())
        self.assertEqual(self.line(s.screen(), "a:824:handoff"), "├ ● handoff · claude · 0s")

    def test_elapsed_times_move_while_the_run_is_live(self):
        s = self.session()
        self.clock.tick()
        self.assertTrue(s.refresh())
        self.assertEqual(text_of(s.screen()["header"][0])[:17], "running · 7m29s ·")
        self.assertFalse(s.refresh())  # same clock, same folder: nothing to push

    def test_quiet_stopped_and_finished(self):
        s = self.session()
        self.clock.tick(11 * 60 * 1000)  # nothing written for 11 minutes, the runner still alive
        s.refresh()
        head = s.screen()["header"][0][0]
        self.assertEqual(head, {"text": "quiet for 11m (agents may still be working)", "tone": "warning"})
        self.alive = False
        s.refresh()
        head = s.screen()["header"][0][0]
        self.assertEqual(head, {"text": f"stopped · resume: supersprint.py run --resume {RUN} --detach", "tone": "error"})
        self.assertFalse(s.screen()["live"])
        self.assertEqual(self.line(s.screen(), "t:827"), "⏸ #827 Archive runs · waits for #824")  # a stopped run does not count up

        sc = self.session(runcase.load_case("finished")).screen()
        self.assertEqual(sc["header"][0][0], {"text": "finished 11:40 · 1 ready · 1 needs you · 2 deferred", "tone": "ok"})
        self.assertEqual(self.find(sc, "t:824")["cells"][0], {"text": "✖ ", "tone": "error"})

    def test_a_dead_runner_reads_as_stopped(self):
        self.alive = False
        sc = self.session(runcase.load_case("stopped")).screen()
        self.assertEqual(sc["header"][0][0]["tone"], "error")
        self.assertTrue(sc["header"][0][0]["text"].startswith("stopped · resume: "))


class EmptyAndDamagedTest(Base):
    def test_no_run_yet(self):
        s = self.session(empty=True)
        sc = s.screen()
        self.assertEqual(sc["title"], "supersprint")
        self.assertEqual(text_of(sc["sections"][0]["rows"][0]["cells"]), screens.EMPTY_TEXT)
        self.assertIn("supersprint.py run --detach", screens.EMPTY_TEXT)
        self.assertEqual((sc["focus"], sc["keys"]), (None, []))
        self.assertEqual(s.press("j")["focus"], None)

    def test_a_run_that_starts_while_open_shows(self):
        s = self.session(empty=True)
        shutil.rmtree(self.state / "runs")
        runcase.materialize(fixture(), self.root)
        self.clock.tick(screens.RUNS_EVERY_MS)
        self.assertTrue(s.refresh())
        self.assertEqual(s.screen()["title"], f"run {RUN}")

    def test_a_damaged_run_keeps_the_last_good_view(self):
        s = self.session()
        runcase.write_at(self.run_dir / "run.json", '{"id": "2026', "2026-10-27T11:40:01")
        self.clock.tick()
        self.assertTrue(s.refresh())
        sc = s.screen()
        self.assertEqual(sc["title"], f"run {RUN}")
        self.assertIsNotNone(self.find(sc, "t:824"))
        self.assertEqual(sc["notice"], f"Run {RUN} can't be read right now; this is the last good view.")
        runcase.write_at(self.run_dir / "run.json", json.dumps(self.case["run"]), "2026-10-27T11:40:02")
        self.clock.tick()
        s.refresh()
        self.assertEqual(s.screen()["notice"], "")

    def test_a_damaged_run_with_nothing_to_fall_back_on(self):
        s = self.session(change=lambda f: f["files"].pop("run.json"))
        runcase.write_at(self.run_dir / "run.json", "not json", "2026-10-27T11:39:58")
        self.clock.tick(screens.RUNS_EVERY_MS)
        s.refresh()
        sc = s.screen()
        self.assertEqual(text_of(sc["sections"][0]["rows"][0]["cells"]), f"Run {RUN} can't be read: its run.json is damaged.")


class FocusTest(Base):
    def test_j_k_and_arrows_move_and_clamp(self):
        s = self.session()
        self.assertIsNone(s.screen()["focus"])
        self.assertEqual(s.screen()["keys"], [{"key": "j/k", "label": "move"}])
        self.assertEqual(s.press("j")["focus"], "t:824")
        self.assertEqual(s.press("ArrowDown")["focus"], "a:824:review-correctness")
        self.assertEqual(s.press("Tab")["focus"], "a:824:review-spec")
        self.assertEqual(s.press("k")["focus"], "a:824:review-correctness")
        for _ in range(9):
            s.press("j")
        self.assertEqual(s.screen()["focus"], "t:827")
        self.assertEqual(s.press("Shift+Tab")["focus"], "t:826")
        for _ in range(9):
            s.press("ArrowUp")
        self.assertEqual(s.screen()["focus"], "t:824")
        self.assertEqual(s.press("x")["focus"], "t:824")  # a key that does nothing

    def test_with_nothing_focused_up_lands_on_the_last_row(self):
        self.assertEqual(self.session().press("k")["focus"], "t:827")

    def test_a_click_focuses_its_row(self):
        s = self.session()
        self.assertEqual(s.click("a:824:review-spec")["focus"], "a:824:review-spec")
        self.assertEqual(s.click("t:824:strip")["focus"], "a:824:review-spec")  # not focusable

    def test_focus_is_kept_across_refresh_and_falls_back_to_the_ticket(self):
        s = self.session()
        s.click("t:826")
        self.clock.tick()
        s.refresh()
        self.assertEqual(s.screen()["focus"], "t:826")
        s.click("a:824:review-spec")
        runcase.write_at(self.run_dir / "824.review-spec.json", "{}", "2026-10-27T11:40:01")
        self.clock.tick()
        s.refresh()
        self.assertIsNone(self.find(s.screen(), "a:824:review-spec"))
        self.assertEqual(s.screen()["focus"], "t:824")


class RunChoiceTest(Base):
    def test_the_newest_run_shows_and_a_new_one_takes_over(self):
        s = self.session()
        newer = fixture()
        newer["run"]["id"] = "20261027-120000"
        newer["runMtime"] = "2026-10-27T12:00:00"
        newer["files"]["run.json"] = "2026-10-27T12:00:00"
        runcase.materialize(newer, self.tmp / "other")
        shutil.move(str(self.tmp / "other" / ".supersprint" / "runs" / "20261027-120000"), str(self.state / "runs"))
        self.clock.tick(1000)
        s.refresh()
        self.assertEqual(s.screen()["title"], f"run {RUN}")  # looked again only every few seconds
        self.clock.tick(screens.RUNS_EVERY_MS)
        self.assertTrue(s.refresh())
        self.assertEqual(s.screen()["title"], "run 20261027-120000")


class ScaleTest(Base):
    def test_ten_tickets_and_thirty_agents(self):
        def change(f):
            ids = [str(900 + i) for i in range(10)]
            f["run"]["prepared"] = [{"id": i, "worktree": f"/w/{i}"} for i in ids]
            f["run"]["tickets"] = {i: {"ref": f"#{i}", "name": f"Ticket {i}", "stage": "review-spec"} for i in ids}
            f["files"] = {"run.json": "2026-10-27T11:39:58", "log.txt": "2026-10-27T11:39:58"}
            for i in ids:
                f["files"].update({f"{i}.plan.prompt.md": "2026-10-27T11:32:32", f"{i}.plan.json": "2026-10-27T11:33:40",
                                   f"{i}.implement.prompt.md": "2026-10-27T11:33:41", f"{i}.implement.json": "2026-10-27T11:38:00",
                                   **{f"{i}.review-{lens}.prompt.md": "2026-10-27T11:39:58" for lens in ("spec", "correctness", "standards")}})
            f["contents"] = {}
        s = self.session(change=change)
        self.assertEqual(len(s.rows), 40)
        started = time.perf_counter()
        for _ in range(20):
            self.clock.tick()
            s.refresh()
            s.press("j")
        took = (time.perf_counter() - started) / 20
        self.assertLess(took, 0.25, f"{took:.3f}s a refresh")
        self.assertEqual(s.screen()["focus"], s.rows[19])


if __name__ == "__main__":
    unittest.main()
