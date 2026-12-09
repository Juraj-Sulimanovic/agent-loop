"""The factory view: the board, past runs and the ship list, built from the CLI's output (`tickets
--all`, `handoffs`, `stack plan`) and the runs' snapshots, and printed by `supersprint.py factory`.
The inputs are the panel's board test, one for one.

tests/golden/factory/board.json is what the command prints for those inputs; the panel's Board, Runs
and Ship tests are fed it (panel/hooks/goldens.test-data.ts, written by tests.test_runmodel). Write
both again, in this order, the run model last:

    python3 -m unittest discover -s tests
    UPDATE_GOLDEN=1 python3 -m unittest tests.test_detail tests.test_factory tests.test_runmodel
"""

from __future__ import annotations

import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.stdin = io.StringIO("")
import runcase  # noqa: E402
import runmodel  # noqa: E402
from runcase import NOTES, STACK, TICKETS, fixture, ms  # noqa: E402

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "supersprint.py"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        zone = runcase.pinned_utc()
        zone.__enter__()
        self.addCleanup(zone.__exit__, None, None, None)

    def snap(self, case: dict | None = None, name: str = "a") -> dict:
        case = case or fixture()
        run_dir = runcase.materialize(case, self.tmp / name)
        return runmodel.read(run_dir, ms(case["now"]), alive=lambda pid: True)


class BoardTest(Base):
    def test_the_board_has_the_columns_in_order_with_blockers_named(self):
        f = runmodel.factory(TICKETS, NOTES, STACK, [self.snap()], ms("2026-10-27T11:40:00"))
        self.assertEqual([(c["column"], c["ref"], c["name"], c["reason"]) for c in f["board"]], [
            ("Ready", "#900", "Ready one", ""),
            ("Blocked", "#901", "Blocked one", "waiting on #900"),
            ("In a run", "#824", "Show runs without reading their payload", ""),
            ("In a run", "#827", "Archive runs", "waits for #824"),
            ("Needs you", "#826", "Export runs", ""),
            ("Ready to ship", "#825", "Filter runs", ""),
        ])
        self.assertEqual(f["at"], ms("2026-10-27T11:40:00"))

    def test_a_part_that_could_not_be_read_is_empty_and_the_rest_stays(self):
        f = runmodel.factory(None, NOTES, None, [], 0)
        self.assertEqual([c["ref"] for c in f["board"]], ["#826", "#825"])
        self.assertEqual(f["ship"][0]["stack"], "")
        f = runmodel.factory(TICKETS, None, None, [], 0)
        self.assertEqual(([c["ref"] for c in f["board"]], f["ship"]), (["#900", "#901"], []))

    def test_board_ids_sort_by_number_within_a_column(self):
        tickets = [{"id": i, "ref": f"#{i}", "name": i, "status": "ready", "reason": ""} for i in ("1000", "99", "ABC-10", "ABC-9")]
        self.assertEqual([c["id"] for c in runmodel.factory(tickets, [], {}, [], 0)["board"]], ["99", "1000", "ABC-9", "ABC-10"])


class ShipTest(Base):
    def test_ready_and_shipped_tickets_with_commit_risk_stack_and_pr(self):
        f = runmodel.factory(TICKETS, NOTES, STACK, [], 0)
        self.assertEqual(f["ship"], [
            {"id": "825", "ref": "#825", "title": "Filter runs", "commit": "filter the runs list", "risk": "high",
             "stack": "1 of 1", "pr": "", "status": "ready"},
            {"id": "830", "ref": "#830", "title": "Old one", "commit": "", "risk": "normal",
             "stack": "", "pr": "https://github.com/acme/repo/pull/12", "status": "shipped"},
        ])


class RefTest(unittest.TestCase):
    def test_a_ticket_not_on_the_board_gets_the_tracker_s_ref(self):
        notes = [{"id": "ABC-3", "status": "shipped", "title": "Old", "body": ""},
                 {"id": "41", "status": "needs-human", "title": "Stuck", "body": ""}]
        f = runmodel.factory([], notes, None, [], 0)
        self.assertEqual([t["ref"] for t in f["ship"]], ["ABC-3"])
        self.assertEqual([c["ref"] for c in f["board"]], ["#41"])

class RunsTest(Base):
    def test_past_runs_newest_first_with_outcome_duration_cost_and_counts(self):
        live = self.snap(name="live")
        done = self.snap(runcase.load_case("finished"), name="done")
        done["runId"], done["startedMs"] = "20261027-100000", ms("2026-10-27T10:00:00")
        f = runmodel.factory([], [], {}, [done, live], ms("2026-10-27T11:45:00"))
        self.assertEqual([(r["id"], r["outcome"]) for r in f["runs"]], [(runcase.RUN_ID, "running"), ("20261027-100000", "finished")])
        past = f["runs"][1]
        self.assertEqual((past["durationMs"], past["tickets"], past["ready"], past["needsYou"]),
                         (ms("2026-10-27T11:40:00") - ms("2026-10-27T10:00:00"), 4, 1, 1))
        self.assertEqual(past["costUsd"], done["usage"]["costUsd"])


class CommandTest(Base):
    """`supersprint.py factory` on a project with the file tracker: the three CLI calls run for real."""

    def test_factory_prints_the_board_runs_and_ship_list(self):
        case = fixture()
        case["handoffs"] = {"825": "---\nid: 825\nstatus: ready\ntitle: Filter runs\nrisk: high\nbranch: feat/825\nbase: main\n"
                                   f"worktree: {self.tmp / 'wt'}\n"
                                   "---\n\n## Commit message\nfilter the runs list\n"}
        run_dir = runcase.materialize(case, self.tmp)
        state = run_dir.parent.parent
        (state / "tickets.json").write_text(json.dumps([
            {"id": "900", "name": "Ready one", "status": "Sprint Backlog"},
            {"id": "901", "name": "Blocked one", "status": "Sprint Backlog", "blockers": ["900"]},
        ]))
        git = lambda *a: subprocess.run(["git", *a], cwd=self.tmp, check=True, capture_output=True)  # noqa: E731
        git("init", "-q", "-b", "main")
        git("-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base")
        git("worktree", "add", "-q", str(self.tmp / "wt"), "-b", "feat/825")
        done = subprocess.run([sys.executable, str(SCRIPT), "--config", str(state / "config.json"), "factory"],
                              cwd=self.tmp, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        f = json.loads(done.stdout)
        self.assertEqual(sorted(f), ["at", "board", "errors", "runs", "ship"])
        self.assertEqual(f["errors"], [])
        board = {c["ref"]: c["column"] for c in f["board"]}
        self.assertEqual((board.get("#900"), board.get("#901"), board.get("#825")), ("Ready", "Blocked", "Ready to ship"))
        self.assertEqual([r["id"] for r in f["runs"]], [runcase.RUN_ID])
        self.assertEqual([(t["ref"], t["commit"], t["stack"]) for t in f["ship"]], [("#825", "filter the runs list", "1 of 1")])
        for e in f["errors"]:  # a part that crashed says how, not "Traceback (most recent call last):"
            self.assertNotIn("Traceback", e)
            self.assertRegex(e, r"^`[a-z -]+`: \S")


    def test_an_empty_board_and_nothing_to_ship_are_not_errors(self):
        run_dir = runcase.materialize(fixture(), self.tmp)
        state = run_dir.parent.parent
        (state / "tickets.json").write_text("[]")
        subprocess.run(["git", "init", "-q"], cwd=self.tmp, check=True)
        done = subprocess.run([sys.executable, str(SCRIPT), "--config", str(state / "config.json"), "factory"],
                              cwd=self.tmp, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)
        f = json.loads(done.stdout)
        self.assertEqual((f["errors"], f["ship"]), ([], []))


GOLDEN = runcase.GOLDEN.parent / "factory"
PAST_RUN = "20261027-100000"


class GoldenTest(unittest.TestCase):
    """The factory of the panel's board test, as `supersprint.py factory` prints it, against its
    golden file: the board, ship list and two runs, a past finished one and the newest mid-build."""

    def test_board_golden(self):
        def snap(name: str) -> dict:
            return json.loads((runcase.GOLDEN / f"{name}.json").read_text(encoding="utf-8"))
        past = {**snap("finished"), "runId": PAST_RUN, "startedMs": ms("2026-10-27T10:00:00"),
                "nowMs": ms("2026-10-27T10:20:00"), "finishedMs": ms("2026-10-27T10:20:00")}
        newest = snap("mid-build")
        out = runmodel.factory(TICKETS, NOTES, STACK, [past, newest], newest["nowMs"])
        out["errors"] = []  # the command's shape: no part failed
        printed = json.dumps(out, indent=2, ensure_ascii=False) + "\n"
        golden = GOLDEN / "board.json"
        if os.environ.get("UPDATE_GOLDEN"):
            golden.parent.mkdir(parents=True, exist_ok=True)
            golden.write_text(printed, encoding="utf-8")
        self.assertEqual(printed, golden.read_text(encoding="utf-8"))
        self.assertEqual([r["id"] for r in out["runs"]], [runcase.RUN_ID, PAST_RUN])


if __name__ == "__main__":
    unittest.main()
