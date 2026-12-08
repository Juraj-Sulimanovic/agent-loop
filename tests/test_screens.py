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
        self.assertEqual(sc["shape"], "screen-2")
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
        self.assertEqual(s.screen()["keys"], [{"key": "j/k", "label": "move"}, {"key": "enter", "label": "open"}])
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


# --- drilling down: a ticket and an agent ----------------------------------------------------------

TICKET = f"run/{RUN}/ticket/824"


class DrillBase(Base):
    def opened(self, name: str, repo: str | None = None) -> screens.Session:
        """A session over a detail case, with the case's ticket open (and its agent, when it names one)."""
        case = runcase.detail_case(name)
        s = self.session(case["run"])
        if repo:
            cfg = self.state / "config.json"
            cfg.write_text(json.dumps({**json.loads(cfg.read_text()), "repo": repo}))
        at = f"run/{RUN}/ticket/{case['ticket']}" + (f"/agent/{case['agent']}" if case["agent"] else "")
        s.goto(at)
        return s

    @staticmethod
    def titles(sc: dict) -> list[str]:
        return [sec["title"] for sec in sc["sections"]]

    def block(self, sc: dict, section: str) -> dict:
        [r] = [r for r in self.rows(sc, section) if "block" in r]
        self.assertFalse(r["focusable"])  # selecting its text must not move the focus
        return r["block"]


class OpenAndBackTest(DrillBase):
    def test_enter_opens_the_focused_ticket_then_its_agent_and_esc_goes_back(self):
        s = self.session()
        s.press("j")
        sc = s.press("Enter")
        self.assertEqual(sc["title"], f"run {RUN} › #824 Show runs without reading their payload")
        self.assertEqual(sc["location"], TICKET)
        self.assertEqual(sc["trail"], ["", TICKET])
        self.assertEqual([r["key"] for r in self.rows(sc, "agents") if r["focusable"]],
                         ["a:824:plan", "a:824:implement", "a:824:review-correctness", "a:824:review-spec", "a:824:review-standards"])
        s.press("j")
        s.press("j")
        s.press("j")
        sc = s.press("Enter")  # the third agent
        self.assertEqual(sc["title"], f"run {RUN} › #824 › review-correctness")
        self.assertEqual(sc["location"], f"{TICKET}/agent/review-correctness")
        self.assertEqual(sc["trail"], ["", TICKET, f"{TICKET}/agent/review-correctness"])

        sc = s.press("Escape")
        self.assertEqual(sc["location"], TICKET)
        self.assertEqual(sc["focus"], "a:824:review-correctness")  # the agent it was opened from
        sc = s.press("h")
        self.assertEqual((sc["location"], sc["title"], sc["focus"]), ("", f"run {RUN}", "t:824"))
        self.assertEqual(s.press("Escape")["location"], "")  # nothing left to go back from

    def test_enter_on_a_running_agent_of_the_run_screen_opens_it_on_its_ticket(self):
        s = self.session()
        s.click("a:824:review-spec")
        sc = s.press("Enter")
        self.assertEqual((sc["location"], sc["trail"]), (f"{TICKET}/agent/review-spec", ["", TICKET, f"{TICKET}/agent/review-spec"]))
        sc = s.press("Escape")  # the same way back as after a reload of its location
        self.assertEqual((sc["location"], sc["focus"]), (TICKET, "a:824:review-spec"))
        self.assertEqual(s.press("Escape")["focus"], "a:824:review-spec")

    def test_the_keys_on_offer_follow_the_screen(self):
        s = self.session()
        keys = lambda sc: [k["key"] for k in sc["keys"]]  # noqa: E731
        self.assertEqual(keys(s.screen()), ["j/k", "enter"])
        s.press("j")
        self.assertEqual(keys(s.press("Enter")), ["j/k", "enter", "esc"])
        s.goto(f"{TICKET}/agent/review-spec")
        self.assertEqual(keys(s.screen()), ["esc"])


class LocationTest(DrillBase):
    def test_a_location_opens_the_same_place_in_a_new_session(self):
        s = self.opened("claude-agent")
        sc = s.screen()
        self.assertEqual(sc["location"], f"{TICKET}/agent/review-spec")
        self.assertEqual(sc["trail"], ["", TICKET, f"{TICKET}/agent/review-spec"])
        self.assertEqual(s.press("Escape")["location"], TICKET)  # back lands on the ticket
        self.assertEqual(s.press("Escape")["location"], "")

    def test_going_to_a_location_is_how_back_and_forward_work(self):
        s = self.opened("claude-agent")
        s.goto(TICKET)
        self.assertEqual(s.screen()["focus"], "a:824:review-spec")
        s.goto(f"{TICKET}/agent/review-spec")
        self.assertEqual(s.screen()["location"], f"{TICKET}/agent/review-spec")
        s.goto("")
        self.assertEqual(s.screen()["location"], "")

    def test_names_with_slashes_are_encoded(self):
        s = self.session()
        s.goto(f"run/{RUN}/ticket/a%2Fb")
        sc = s.screen()
        self.assertEqual(sc["location"], f"run/{RUN}/ticket/a%2Fb")
        self.assertIn("not in run", text_of(sc["sections"][0]["rows"][0]["cells"]))

    def test_a_location_that_means_nothing_shows_the_run(self):
        s = self.session()
        for at in ("nonsense", "run", f"run/{RUN}/agent/x", f"run/{RUN}/ticket/824/agent", "run/../ticket/824"):
            s.goto(at)
            self.assertEqual(s.screen()["location"], "", at)

    def test_an_open_ticket_stays_in_its_run_when_a_newer_run_starts(self):
        s = self.session()
        s.goto(TICKET)
        newer = self.state / "runs" / "20261027-120000"
        newer.mkdir()
        runcase.write_at(newer / "run.json", json.dumps({"id": "20261027-120000", "started": "2026-10-27T12:00:00",
                                                         "tickets": {}}), self.clock.now + 1000)
        self.clock.tick(5000)
        s.refresh()
        sc = s.screen()
        self.assertEqual(sc["location"], TICKET)
        self.assertIn("#824 Show runs", sc["title"])
        self.assertEqual(sc["trail"], [f"run/{RUN}", TICKET])  # now a past run: back leads to it
        sc = s.press("Escape")
        self.assertEqual((sc["title"], sc["location"]), (f"run {RUN}", f"run/{RUN}"))
        sc = s.press("Escape")
        self.assertEqual((sc["title"], sc["location"]), ("run 20261027-120000", ""))  # and then to the newest

    def test_a_past_run_s_ticket_leads_back_to_that_run_after_a_reload(self):
        s = self.session()
        newer = self.state / "runs" / "20261027-120000"
        newer.mkdir()
        runcase.write_at(newer / "run.json", json.dumps({"id": "20261027-120000", "started": "2026-10-27T12:00:00",
                                                         "tickets": {}}), self.clock.now + 1000)
        self.clock.tick(5000)
        s.goto(TICKET)
        self.assertEqual(s.screen()["trail"], [f"run/{RUN}", TICKET])
        self.assertEqual(s.press("Escape")["location"], f"run/{RUN}")


class TicketScreenTest(DrillBase):
    def test_plan_agents_reviews_change_and_note(self):
        sc = self.opened("reviewed-ticket").screen()
        self.assertEqual(self.titles(sc), ["Plan", "Agents · 7", "Review · 1 major, 1 minor", "Change · against origin/main",
                                           "Diff", "Handoff note"])
        self.assertEqual(self.block(sc, "plan"), {"kind": "plan", "text": "Read only the run headers."})
        self.assertEqual(text_of(self.rows(sc, "plan")[1]["cells"]), "2 files: runs.ts, api.ts")
        review = [text_of(r["cells"]) for r in self.rows(sc, "review-0")]
        self.assertEqual(review, [
            "major (correctness · confirmed) runs.ts:12 The payload is still read for archived runs.",  # worst first
            "minor (standards) api.ts:3 A name reads oddly.",
            "blocker (correctness · refuted) runs.ts:40 The cache is never cleared.",  # refuted last
            "→ fix 1: Archived runs now skip the payload too.",
        ])
        tones = [r["cells"][0].get("tone") for r in self.rows(sc, "review-0")]
        self.assertEqual(tones, ["warning", "dim", "error", "accent"])  # a refuted finding keeps its colour
        self.assertEqual({c.get("tone") for c in self.rows(sc, "review-0")[2]["cells"][1:]}, {"dim"})  # the rest dims
        self.assertEqual(self.block(sc, "change"), {"kind": "stat", "text": runcase.STAT.rstrip()})
        self.assertEqual(self.block(sc, "diff")["kind"], "diff")
        self.assertIn("+  return load(false)", self.block(sc, "diff")["text"])
        self.assertEqual(self.block(sc, "handoff"), {"kind": "handoff", "text": "## Summary\nRuns load without their payload."})
        self.assertEqual(text_of(sc["header"][0]), "✔ #824 Show runs without reading their payload · ready · 1 fix round · high risk")

    def test_where_it_lives_as_links_and_values_to_copy(self):
        sc = self.opened("reviewed-ticket", repo="acme/app").screen()
        links = {r["key"]: (text_of(r["cells"]), r["link"]) for r in self.rows(sc, "change") if r["link"]}
        self.assertEqual(links, {
            "branch": ("branch feat/824", {"href": "https://github.com/acme/app/tree/feat/824", "copy": "feat/824"}),
            "worktree": ("worktree /w/824", {"copy": "/w/824"}),
            "commit": ("commit abc1234", {"href": "https://github.com/acme/app/commit/abc1234", "copy": "abc1234"}),
            "pr": ("pull request https://github.com/acme/app/pull/12", {"href": "https://github.com/acme/app/pull/12"}),
        })

    def test_without_a_repository_nothing_links_outside(self):
        sc = self.opened("reviewed-ticket").screen()
        links = {r["key"]: r["link"] for r in self.rows(sc, "change") if r["link"]}
        self.assertEqual(links["branch"], {"copy": "feat/824"})
        self.assertEqual(links["commit"], {"copy": "abc1234"})

    def test_a_ticket_not_yet_reviewed_or_handed_off(self):
        sc = self.opened("running-ticket").screen()
        self.assertEqual(self.titles(sc), ["Plan", "Agents · 5", "Change · against origin/main", "Diff", "Handoff note"])
        self.assertEqual(text_of(self.rows(sc, "handoff")[0]["cells"]), "Not handed off yet.")
        self.assertEqual(self.line(sc, "a:824:review-spec"), "● review-spec · running 2s")
        self.assertEqual(self.line(sc, "a:824:review-standards"), "✔ review-standards · 1s")

    def test_the_run_s_tickets_sit_beside_it_and_link_to_each(self):
        sc = self.opened("running-ticket").screen()
        [aside] = sc["aside"]
        self.assertEqual(aside["title"], "Tickets · 4")
        self.assertEqual([(text_of(r["cells"]), r["link"]) for r in aside["rows"]][:2], [
            ("● #824 Show runs without reading their payload", {"go": TICKET}),
            ("✔ #825 Filter runs", {"go": f"run/{RUN}/ticket/825"}),
        ])
        self.assertTrue(aside["rows"][0].get("current"))
        self.assertEqual(self.session().screen()["aside"], [])  # the run screen is the list itself


class AgentScreenTest(DrillBase):
    def test_a_finished_agent_has_its_usage_answer_and_prompt(self):
        sc = self.opened("finished-agent").screen()
        self.assertEqual(text_of(sc["header"][0]), "✔ #824 review-standards · codex gpt-5 · done in 1m01s · 32k tok · $0.12 · exit 0")
        self.assertEqual(self.titles(sc), ["Activity", "Answer", "Prompt · 45 lines"])
        answer = self.block(sc, "answer")
        self.assertEqual(answer["kind"], "answer")
        self.assertIn('"A name reads oddly."', answer["text"])
        self.assertTrue(self.block(sc, "prompt")["text"].endswith("line 45"))
        self.assertEqual(text_of(self.rows(sc, "activity")[0]["cells"]), "Nothing streamed yet.")

    def test_a_running_agent_s_feed_updates_while_it_is_open(self):
        s = self.opened("claude-agent")
        sc = s.screen()
        self.assertEqual(sc["sections"][0]["title"], "Activity · live")
        self.assertTrue(sc["live"])
        self.assertEqual(text_of(self.rows(sc, "activity")[0]["cells"]), "⚙ Bash git ls-files")
        self.assertEqual(text_of(self.rows(sc, "answer")[0]["cells"]), "Not answered yet.")
        log = self.run_dir / "824.review-spec.log"
        edit = {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": "/w/824/app/api.ts"}}]}}
        runcase.write_at(log, log.read_text().split("--- stderr")[0] + json.dumps(edit) + "\n", self.clock.now)
        self.clock.tick()
        self.assertTrue(s.refresh())
        self.assertIn("⚙ Edit /w/824/app/api.ts", [text_of(r["cells"]) for r in self.rows(s.screen(), "activity")])

    def test_a_failed_agent_says_why(self):
        sc = self.opened("failed-agent").screen()
        self.assertEqual(text_of(sc["header"][0]), "✖ #824 handoff2 · failed after 0s")
        self.assertEqual(text_of(sc["header"][1]), "failed: claude exited 1: overloaded")
        self.assertEqual(sc["header"][1][0]["tone"], "error")

    def test_an_agent_the_ticket_never_ran(self):
        s = self.session()
        s.goto(f"{TICKET}/agent/nope")
        self.assertEqual(text_of(s.screen()["sections"][0]["rows"][0]["cells"]), "#824 has no agent nope in this run.")


if __name__ == "__main__":
    unittest.main()
