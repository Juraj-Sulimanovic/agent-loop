"""The detail of an opened ticket or agent: `supersprint.py detail <run> <ticket> [agent]` over the
fixture run folders, against golden files, and over a real git repository for the diff.

Each case in tests/fixtures/details/ names a run case (tests/fixtures/runs/), what is opened, and
what it adds to the run folder. What the detail holds is what the panel's drill-down shows
(panel/hooks/views.tsx), field for field, plus the full diff and the pull request, which the panel
leaves out. The panel's drill-down tests are fed these goldens (panel/hooks/goldens.test-data.ts,
written by tests.test_runmodel), so write them again in this order, the run model last:

    python3 -m unittest tests.test_detail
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
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.stdin = io.StringIO("")
import runcase  # noqa: E402
import runmodel  # noqa: E402
import runner  # noqa: E402
import supersprint as al  # noqa: E402
from runcase import detail_case, ms  # noqa: E402

CASES = runcase.FIXTURES / "details"
GOLDEN = runcase.GOLDEN.parent / "detail"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        zone = runcase.pinned_utc()
        zone.__enter__()
        self.addCleanup(zone.__exit__, None, None, None)

    def cli(self, root: Path, argv: list[str], now: int, alive: bool = True, git=runcase.fake_git) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        cwd = os.getcwd()
        os.chdir(root)
        code = 0
        try:
            with mock.patch.object(runmodel, "clock", lambda: now), \
                    mock.patch.object(runner, "pid_alive", lambda pid: alive), \
                    mock.patch.object(runmodel, "git_run", git), redirect_stdout(out), redirect_stderr(err):
                al.main(argv)
        except SystemExit as e:
            code = e.code if isinstance(e.code, int) else 1
            err.write(str(e.code))
        finally:
            os.chdir(cwd)
        return code, out.getvalue(), err.getvalue()

    def printed(self, name: str) -> str:
        case = detail_case(name)
        root = self.tmp / name
        runcase.materialize(case["run"], root)
        argv = ["detail", case["run"]["run"]["id"], case["ticket"], *([case["agent"]] if case["agent"] else []), "--json"]
        code, out, err = self.cli(root, argv, ms(case["run"]["now"]), case["run"]["pidAlive"])
        self.assertEqual(code, 0, err)
        return out

    def detail(self, name: str) -> dict:
        return json.loads(self.printed(name))


class TicketTest(Base):
    def test_a_reviewed_ticket_has_its_plan_rounds_fix_change_and_note(self):
        d = self.detail("reviewed-ticket")
        self.assertEqual((d["kind"], d["id"], d["ref"], d["name"]), ("ticket", "824", "#824", "Show runs without reading their payload"))
        self.assertEqual(d["plan"], {"summary": "Read only the run headers.", "files": ["runs.ts", "api.ts"]})
        [r] = d["rounds"]
        self.assertEqual(r["round"], 0)
        self.assertEqual(r["fix"], {"label": "fix1", "summary": "Archived runs now skip the payload too."})
        self.assertEqual([(f["severity"], f["verified"], f["refuted"]) for f in r["findings"]],
                         [("minor", False, False), ("major", True, False), ("blocker", False, True)])
        self.assertEqual(r["findings"][1], {"severity": "major", "file": "runs.ts", "line": 12, "lens": "correctness",
                                            "issue": "The payload is still read for archived runs.", "verified": True, "refuted": False})
        self.assertEqual(d["handoff"], "## Summary\nRuns load without their payload.")  # without its front matter
        self.assertEqual(d["pr"], "https://github.com/acme/app/pull/12")  # from the front matter
        self.assertEqual(d["diffStat"], runcase.STAT.rstrip())  # from where it branched off, not the base's tip
        self.assertIn("+  return load(false)", d["diff"])
        self.assertEqual((d["branch"], d["worktree"], d["base"], d["commit"]), ("feat/824", "/w/824", "origin/main", "abc1234"))
        self.assertEqual([(a["label"], a["state"]) for a in d["agents"]],
                         [("plan", "done"), ("implement", "done"), ("review-correctness", "done"), ("review-spec", "done"),
                          ("review-standards", "done"), ("fix1", "done"), ("handoff", "done")])

    def test_a_ticket_mid_review_has_running_agents_and_no_note(self):
        d = self.detail("running-ticket")
        self.assertEqual([(a["label"], a["state"], a["endMs"] is None) for a in d["agents"] if a["label"].startswith("review")],
                         [("review-correctness", "running", True), ("review-spec", "running", True), ("review-standards", "done", False)])
        self.assertEqual((d["rounds"], d["handoff"], d["pr"]), ([], "", ""))  # no review round yet, not handed off

    def test_a_note_from_an_earlier_run_is_not_shown(self):
        def change(case):
            case["handoffs"] = {"824": "---\nid: 824\n---\n\nAn older note.\n"}
        case = runcase.apply(runcase.load_case("mid-build"), {})
        change(case)
        runcase.materialize(case, self.tmp)
        code, out, err = self.cli(self.tmp, ["detail", runcase.RUN_ID, "824"], ms(case["now"]))
        self.assertEqual(code, 0, err)
        self.assertEqual(json.loads(out)["handoff"], "")


class AgentTest(Base):
    def test_a_finished_agent_has_its_answer_usage_and_prompt(self):
        d = self.detail("finished-agent")
        self.assertEqual((d["kind"], d["label"], d["state"], d["tool"], d["model"]), ("agent", "review-standards", "done", "codex", "gpt-5"))
        self.assertEqual(d["usage"], {"tokens": 32000, "costUsd": 0.12, "durationMs": 61000, "exitCode": 0})
        self.assertIn('"A name reads oddly."', d["answer"])
        self.assertNotIn("usage", d["answer"])  # the usage is shown above, not in the answer
        self.assertEqual(d["promptLines"], 45)
        self.assertTrue(d["prompt"].endswith("line 45"))

    def test_a_running_agent_has_its_feed(self):
        d = self.detail("claude-agent")
        self.assertEqual((d["state"], d["tool"], d["answer"], d["usage"]), ("running", "claude", None, None))
        self.assertTrue(d["feed"])
        self.assertTrue(all(line["kind"] in ("tool", "text", "result") for line in d["feed"]))

    def test_a_failed_agent_says_why(self):
        d = self.detail("failed-agent")
        self.assertEqual((d["state"], d["reason"], d["answer"]), ("failed", "claude exited 1: overloaded", None))


class RereadTest(Base):
    def test_an_open_agent_is_read_again_only_when_its_files_change(self):
        case = detail_case("claude-agent")["run"]
        run_dir = runcase.materialize(case, self.tmp)
        now = ms(case["now"])
        snap = runmodel.read(run_dir, now, lambda pid: True, runmodel.Builder(runcase.fake_git))
        detailer = runmodel.Detailer(runcase.fake_git)
        reads = mock.Mock(wraps=runmodel._read_bytes)
        with mock.patch.object(runmodel, "_read_bytes", reads):
            first = detailer.detail(run_dir, snap, "824", "review-spec", now)
            before = reads.call_count
            detailer.detail(run_dir, snap, "824", "review-spec", now + 1000)
            detailer.detail(run_dir, snap, "824", "review-spec", now + 2000)
            self.assertEqual(reads.call_count, before)  # nothing changed: nothing read
            log = run_dir / "824.review-spec.log"
            edit = {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": "/w/824/app/api.ts"}}]}}
            runcase.write_at(log, log.read_text() + json.dumps(edit) + "\n", now + 2000)
            later = detailer.detail(run_dir, snap, "824", "review-spec", now + 3000)
        self.assertGreater(reads.call_count, before)
        self.assertEqual(later["feed"][-1], {"kind": "tool", "text": "Edit /w/824/app/api.ts"})  # the feed shows the new call
        self.assertNotEqual(first["feed"], later["feed"])


class RefusedTest(Base):
    def setUp(self):
        super().setUp()
        self.case = runcase.load_case("mid-build")
        runcase.materialize(self.case, self.tmp)

    def refused(self, argv: list[str]) -> str:
        code, out, err = self.cli(self.tmp, argv, ms(self.case["now"]))
        self.assertNotEqual(code, 0)
        self.assertEqual(out, "")
        return err

    def test_a_ticket_or_agent_not_in_the_run(self):
        self.assertIn("No ticket 999 in run", self.refused(["detail", runcase.RUN_ID, "999"]))
        self.assertIn("No agent nope", self.refused(["detail", runcase.RUN_ID, "824", "nope"]))
        self.assertIn("No run 1999", self.refused(["detail", "1999", "824"]))

    def test_a_name_never_becomes_a_path(self):
        (self.tmp / "secret.prompt.md").write_text("not yours")
        for argv in (["detail", runcase.RUN_ID, "824", "../../../secret"], ["detail", "../..", "824"],
                     ["detail", runcase.RUN_ID, "../824"]):
            self.refused(argv)


class GitTest(Base):
    """The change against a real repository: from where the ticket branched off, so a base that moved
    on adds nothing."""

    def git(self, *args: str, cwd: Path) -> str:
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout

    def test_the_diff_is_against_the_fork_point(self):
        repo = self.tmp / "repo"
        repo.mkdir()
        g = lambda *a: self.git(*a, cwd=repo)  # noqa: E731
        g("init", "-q", "-b", "main")
        g("config", "user.email", "t@example.com")
        g("config", "user.name", "t")
        (repo / "a.txt").write_text("one\n")
        g("add", ".")
        g("commit", "-qm", "base")
        g("checkout", "-qb", "feat/824")
        (repo / "a.txt").write_text("one\ntwo\n")
        g("commit", "-qam", "the ticket")
        g("checkout", "-q", "main")
        (repo / "b.txt").write_text("on main\n")
        g("add", ".")
        g("commit", "-qm", "main moved on")
        g("checkout", "-q", "feat/824")
        case = runcase.load_case("mid-build")
        case["run"]["prepared"][0].update(worktree=str(repo), base="main")
        runcase.materialize(case, self.tmp / "p")
        code, out, err = self.cli(self.tmp / "p", ["detail", runcase.RUN_ID, "824"], ms(case["now"]), git=runmodel.git_run)
        self.assertEqual(code, 0, err)
        d = json.loads(out)
        self.assertIn("a.txt", d["diffStat"])
        self.assertNotIn("b.txt", d["diffStat"])
        self.assertIn("+two", d["diff"])
        self.assertNotIn("b.txt", d["diff"])


class GoldenTest(Base):
    """`detail --json` on each case prints its checked-in golden file exactly."""

    def test_goldens(self):
        names = sorted(p.stem for p in CASES.glob("*.json"))
        self.assertTrue(names)
        for name in names:
            with self.subTest(name):
                printed = self.printed(name)
                golden = GOLDEN / f"{name}.json"
                if os.environ.get("UPDATE_GOLDEN"):
                    golden.parent.mkdir(parents=True, exist_ok=True)
                    golden.write_text(printed)
                self.assertEqual(printed, golden.read_text())
        self.assertEqual(sorted(p.stem for p in GOLDEN.glob("*.json")), names)


if __name__ == "__main__":
    unittest.main()
