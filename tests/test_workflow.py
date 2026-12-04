"""workflows/sprint.js under Node with a fake agent: the Claude Code Workflow path of the loop.

    python3 -m unittest discover -s tests

Skipped when Node is not installed.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import runner  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")


def args(ids, plan_only=False, **project):
    """What `agentloop.py wf start` prints, for fake tickets."""
    tickets = [{"id": i, "ref": f"#{i}", "name": f"Ticket {i}", "url": "", "desc": "d", "worktree": f"/w/{i}",
                "branch": f"feat/{i}", "base": "origin/main", "reviewFile": i == "1"} for i in ids]
    prompts = {f.relative_to(runner.PROMPTS).with_suffix("").as_posix(): f.read_text() for f in runner.PROMPTS.rglob("*.md")}
    return {"run": "r1", "runDir": "/state/runs/r1", "al": "python3 /plugin/scripts/agentloop.py", "stamp": "now",
            "planOnly": plan_only, "tickets": tickets, "prompts": prompts, "schemas": runner.SCHEMAS, "knowledge": [],
            "project": {"root": "/repo", "dir": "/state", "briefPath": "/state/brief.md", "checks": ["make check"],
                        "exclusive": [], "maxParallel": 10, "maxFixRounds": 2, "knowledgeIndex": "",
                        "review": {"lenses": ["spec", "correctness", "standards"], "verify": True, "votes": 3, "file": "REVIEW.md"},
                        "sensitivePaths": ["text.py"], **project}}


@unittest.skipUnless(NODE, "node is not installed")
class WorkflowTest(unittest.TestCase):
    def run_workflow(self, a, scenario="plain"):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump(a, f)
        out = subprocess.run([NODE, str(ROOT / "tests" / "workflow_harness.mjs"), f.name, scenario],
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def run_raw(self, text):
        """Start the workflow with `text` as a string argument; return the process."""
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
            f.write(text)
        return subprocess.run([NODE, str(ROOT / "tests" / "workflow_harness.mjs"), f.name, "plain", "-", "--raw"],
                              capture_output=True, text=True, timeout=60)

    def test_ticket_ids_as_arguments_say_how_to_start_it(self):
        # `/agent-loop:sprint 947 948` once reached the workflow itself, with the ids as its args
        out = self.run_raw("947 948")
        self.assertNotEqual(out.returncode, 0)
        self.assertIn('got "947 948"', out.stderr)
        self.assertIn("/agent-loop:sprint", out.stderr)
        self.assertNotIn("JSON Parse error", out.stderr)

    def test_broken_json_arguments_say_how_to_start_it(self):
        out = self.run_raw(json.dumps(args(["1"])) + "}")  # a hand-copied payload with one brace too many
        self.assertNotEqual(out.returncode, 0)
        self.assertIn("not valid JSON", out.stderr)
        self.assertIn("wf start", out.stderr)

    def test_json_string_arguments_still_work(self):
        out = self.run_raw(json.dumps(args(["1"])))
        self.assertEqual(out.returncode, 0, out.stderr)

    def test_script_from_wf_start_runs_without_args(self):
        import agentloop
        a = args(["1", "9"])
        with tempfile.TemporaryDirectory() as d:
            path = agentloop.write_workflow_script(Path(d), a)
            self.assertTrue(path.read_text().startswith("export const meta = {"))  # the Workflow tool needs meta first
            out = subprocess.run([NODE, str(ROOT / "tests" / "workflow_harness.mjs"), "-", "plain", str(path)],
                                 capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(sorted(x["ref"] for x in json.loads(out.stdout)["result"]["ready"]), ["#1", "#9"])

    def test_workflow_name_differs_from_the_sprint_skill(self):
        # the same name made `/agent-loop:sprint` start the workflow instead of the skill
        self.assertNotRegex((ROOT / "workflows" / "sprint.js").read_text(), r"name: 'sprint',")

    def test_full_run(self):
        out = self.run_workflow(args(["1", "2", "5", "6"]))
        r = out["result"]
        self.assertEqual([(x["ref"], x["rounds"], x["preExisting"]) for x in r["ready"]], [("#1", 1, 1)])
        self.assertEqual(r["deferred"], [{"id": "2", "ref": "#2", "reason": "overlaps #1 on a.py"}])
        self.assertEqual([n["ref"] for n in r["needsHuman"]], ["#6", "#5"])
        self.assertIn("the same issue survived a fix (same bug in c.py)", r["needsHuman"][1]["question"])
        # the native view's rows
        for label in ("plan:#1", "build:#1", "checks:#1", "spec:#1", "correctness:#1", "standards:#1", "verify:#1·1",
                      "fix1:#1", "checks1:#1", "correctness1:#1", "handoff:#1"):
            self.assertIn(label, out["calls"])
        self.assertNotIn("verify:#1·2", out["calls"])                     # the pre-existing blocker skips the skeptic
        # free progress lines in the native view's narrator area, at each stage boundary
        for line in ("#1: implemented, now reviewing", "#1: checks 1 passing", "#1: review · 1 blocking, 0 minor, 1 pre-existing",
                     "#1: fix round 1 for 1 finding(s)", "#1: ready to ship", "#5: needs you: the same issue survived a fix"):
            self.assertTrue(any(l.startswith(line) for l in out["logs"]), (line, out["logs"]))

    def test_prompts(self):
        out = self.run_workflow(args(["1"]))
        p = out["prompts"]
        for label, text in p.items():
            self.assertNotIn("{{", text, label)
        self.assertIn("Run `cd /w/1` before anything else", p["build:#1"])
        self.assertIn("python3 /plugin/scripts/agentloop.py wf checks /w/1 --run r1 --id 1 --base origin/main --files 'a.py'", p["checks:#1"])
        self.assertIn("`git diff tree-1-checks tree-1-checks1`", p["correctness1:#1"])  # re-review sees only the fix
        self.assertIn("-- fixer: fixed: guarded", p["correctness1:#1"])
        self.assertIn("`REVIEW.md` at the worktree root", p["spec:#1"])
        self.assertIn("fix every instance of that class", p["fix1:#1"])
        handoff = p["handoff:#1"]
        self.assertIn("Write `/state/runs/r1/1.handoff.json`", handoff)
        self.assertIn("python3 /plugin/scripts/agentloop.py wf handoff r1 --id 1", handoff)
        self.assertIn('"status": "ready"', handoff)
        self.assertIn('"plan": "# Plan 1"', handoff)                       # `wf handoff` writes it to plans/<id>.md
        self.assertIn("old crash", handoff)                                # pre-existing goes to the note

    def test_red_checks_go_to_the_fixer_before_any_reviewer(self):
        out = self.run_workflow(args(["1"]), scenario="red")
        calls, p = out["calls"], out["prompts"]
        for label in ("spec:#1", "correctness:#1", "standards:#1"):
            self.assertNotIn(label, calls)                                   # round 0 skipped review
        self.assertIn("no reviewer has read this version of the change", p["fix1:#1"])
        self.assertIn("FAILED test_x", p["fix1:#1"])
        self.assertNotIn("--since", p["checks1:#1"])
        self.assertIn("correctness1:#1", calls)
        self.assertNotIn("## Scope: re-review", p["correctness1:#1"])      # the first review reads the whole change
        self.assertIn("#1: fixing the checks before review", out["logs"])

    def test_checks_that_stay_red_need_you(self):
        out = self.run_workflow(args(["1"]), scenario="redforever")
        self.assertEqual(out["result"]["needsHuman"][0]["question"], "checks still failing after 2 fix round(s): make check")
        self.assertFalse([c for c in out["calls"] if c.startswith(("spec", "correctness", "standards", "verify"))])

    def test_checks_that_break_after_a_review_keep_its_findings_for_the_handoff(self):
        out = self.run_workflow(args(["1"]), scenario="redlater")
        p = out["prompts"]
        self.assertEqual(out["result"]["needsHuman"][0]["question"], "checks still failing after 2 fix round(s): make check")
        self.assertIn("this version of the change", p["fix2:#1"])
        self.assertIn("the last fix was not reviewed", p["handoff:#1"])
        self.assertIn("- [major] a.py x", p["handoff:#1"])

    def test_without_the_spec_lens_the_first_lens_judges_the_scope(self):
        a = args(["1"])
        a["project"]["review"]["lenses"] = ["correctness", "standards"]
        p = self.run_workflow(a, scenario="scope")["prompts"]
        self.assertIn("- `extra.py`", p["correctness:#1"])
        self.assertNotIn("extra.py", p["standards:#1"])

    def test_files_outside_the_plan_go_to_the_spec_reviewer(self):
        out = self.run_workflow(args(["1"]), scenario="scope")
        p = out["prompts"]
        self.assertIn("- `extra.py`", p["spec:#1"])
        self.assertIn("class `scope`", p["spec:#1"])
        self.assertNotIn("Files outside the plan", p["correctness:#1"])
        self.assertIn("--since tree-1-checks", p["checks1:#1"])
        self.assertNotIn("Files outside the plan", p["spec1:#1"])
        self.assertIn('"outOfPlan": [\n    "extra.py"\n  ]', p["handoff:#1"])

    def test_high_risk_gets_security_and_votes(self):
        out = self.run_workflow(args(["3"], maxFixRounds=0), scenario="risky")
        self.assertIn("security:#3", out["calls"])
        self.assertEqual(sorted(c for c in out["calls"] if c.startswith("verify")), ["verify:#3·1·v1", "verify:#3·1·v2", "verify:#3·1·v3"])
        self.assertEqual(out["result"]["needsHuman"][0]["ref"], "#3")      # 2 of 3 confirmed: it blocks

    def test_waiting_tickets_stack_on_their_blocker_and_chain(self):
        a = args(["1", "2", "7"], commitAtHandoff=True)
        a["tickets"][1]["waitFor"] = ["1"]                                          # #2 by its tracker, #7 by overlap
        out = self.run_workflow(a)
        r, calls = out["result"], out["calls"]
        self.assertNotIn("plan:#2", calls)                                         # planned only on #1's code
        self.assertIn("plan:#7", calls)                                            # an overlap is only found by planning
        self.assertEqual(sorted(x["ref"] for x in r["ready"]), ["#1", "#2", "#7"])
        bases = {x["ref"]: x["base"] for x in r["ready"]}
        self.assertEqual(bases, {"#1": "origin/main", "#2": "feat/1", "#7": "feat/2"})  # #7 waited twice: on #1, then on #2
        for label in ("stack:#2", "plan2:#2", "build:#2", "stack:#7", "plan2:#7", "stack2:#7", "plan3:#7", "build:#7"):
            self.assertIn(label, calls)
        self.assertLess(calls.index("handoff:#1"), calls.index("stack:#2"))       # it waits for the handoff
        self.assertLess(calls.index("handoff:#2"), calls.index("stack2:#7"))
        self.assertIn("--base feat/2", out["prompts"]["checks:#7"])                # reviews diff against its blocker
        self.assertIn("cd /repo && python3 /plugin/scripts/agentloop.py wf stack r1 --id 2 --onto 1", out["prompts"]["stack:#2"])
        self.assertIn("cd /repo && python3 /plugin/scripts/agentloop.py wf handoff r1 --id 2", out["prompts"]["handoff:#2"])
        self.assertIn("`feat/2`", out["prompts"]["build:#7"])
        self.assertTrue(any(l.startswith("#7: overlaps #2 on a.py; waits for it") for l in out["logs"]), out["logs"])
        self.assertEqual(r["deferred"], [])

    def test_a_blocker_that_needs_you_leaves_its_waiter_deferred(self):
        out = self.run_workflow(args(["5", "8"], commitAtHandoff=True))
        r = out["result"]
        self.assertEqual([n["ref"] for n in r["needsHuman"]], ["#5"])
        self.assertEqual(r["deferred"], [{"id": "8", "ref": "#8", "reason": "waits on #5, which did not finish ready"}])
        self.assertNotIn("stack:#8", out["calls"])                               # never stacked on unfinished work

    def test_a_handoff_that_fails_twice_needs_you_and_its_waiter_is_deferred(self):
        out = self.run_workflow(args(["1", "2"], commitAtHandoff=True), scenario="nohandoff")
        r = out["result"]
        self.assertIn("handoff2:#1", out["calls"])                               # one retry
        self.assertEqual(r["ready"], [])
        self.assertEqual([(n["ref"], n["question"]) for n in r["needsHuman"]], [("#1", "the handoff step failed twice; run the ticket again")])
        self.assertEqual(r["deferred"][0]["reason"], "waits on #1, which did not finish ready")

    def test_work_on_separate_branches_needs_you(self):
        out = self.run_workflow(args(["1", "2"], commitAtHandoff=True), scenario="nostack")
        r = out["result"]
        self.assertEqual([x["ref"] for x in r["ready"]], ["#1"])
        self.assertEqual(r["needsHuman"][0]["question"], "cannot build on #1: the work is on separate branches")
        self.assertNotIn("build:#2", out["calls"])

    def test_a_resolve_request_from_stack_runs_the_agent_then_stacks_again(self):
        out = self.run_workflow(args(["1", "2"], commitAtHandoff=True), scenario="resolve")
        calls = out["calls"]
        self.assertLess(calls.index("stack:#2"), calls.index("resolve1:#1"))
        self.assertLess(calls.index("resolve1:#1"), calls.index("stack.2:#2"))
        self.assertEqual(out["prompts"]["resolve1:#1"], "resolve #1 please")
        self.assertIn("build:#2", calls)
        self.assertEqual(sorted(x["ref"] for x in out["result"]["ready"]), ["#1", "#2"])
        self.assertTrue(any("#1: conflicts with #9; a resolve agent combines them for #2" in l for l in out["logs"]), out["logs"])

    def test_tracker_blocked_ticket_waits_and_stacks(self):
        a = args(["3", "9"], commitAtHandoff=True)
        a["tickets"][1]["waitFor"] = ["3"]
        out = self.run_workflow(a)
        r = out["result"]
        self.assertEqual({x["ref"]: x["base"] for x in r["ready"]}, {"#3": "origin/main", "#9": "feat/3"})
        self.assertLess(out["calls"].index("handoff:#3"), out["calls"].index("stack:#9"))

    def test_without_commits_overlaps_wait_for_the_next_run(self):
        out = self.run_workflow(args(["1", "2"]))
        self.assertEqual(out["result"]["deferred"], [{"id": "2", "ref": "#2", "reason": "overlaps #1 on a.py"}])
        self.assertNotIn("stack:#2", out["calls"])

    def test_max_parallel_starts_later_tickets_in_turn(self):
        out = self.run_workflow(args(["1", "3", "9"], commitAtHandoff=True, maxParallel=1))
        self.assertEqual(sorted(x["ref"] for x in out["result"]["ready"]), ["#1", "#3", "#9"])
        self.assertFalse(any(c.startswith("stack") for c in out["calls"]))       # waiting for a slot needs no stacking

    def test_plan_only(self):
        out = self.run_workflow(args(["1", "2"], plan_only=False) | {"planOnly": True})
        self.assertEqual(out["result"]["stoppedAfter"], "plan")
        self.assertEqual({c.split(":")[0] for c in out["calls"]}, {"plan"})


if __name__ == "__main__":
    unittest.main()
