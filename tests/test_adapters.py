"""Adapters: the command line each tool gets, parsing of recorded headless output, usage, and the
log being written while the agent runs.

    python3 -m unittest discover -s tests
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import adapters  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"
SCHEMA = {"type": "object", "additionalProperties": False, "required": ["files", "note"],
          "properties": {"files": {"type": "array", "items": {"type": "string"}}, "note": {"type": ["string", "null"]}}}


class CommandTest(unittest.TestCase):
    def test_claude_modes(self):
        write = adapters.claude_cmd(SCHEMA, "write", None, [])
        self.assertEqual(write[:4], ["claude", "-p", "--output-format", "stream-json"])
        self.assertIn("--verbose", write)  # claude -p refuses stream-json without it
        self.assertEqual(json.loads(write[write.index("--json-schema") + 1]), SCHEMA)
        self.assertNotIn("--disallowedTools", write)
        check = adapters.claude_cmd(SCHEMA, "check", "opus", ["--effort", "low"])
        self.assertIn("--disallowedTools", check)
        self.assertEqual(check[-4:], ["--model", "opus", "--effort", "low"])

    def test_codex_modes(self):
        read = adapters.codex_cmd(Path("/w"), "s.json", "o.json", "read", None, [])
        self.assertIn("--json", read)
        self.assertEqual(read[read.index("-s") + 1], "read-only")
        self.assertEqual(read[-1], "-")
        write = adapters.codex_cmd(Path(__file__).parent, "s.json", "o.json", "write", "gpt-5", ["--ignore-user-config"])
        self.assertEqual(write[write.index("-s") + 1], "workspace-write")
        self.assertIn("--add-dir", write)  # the git common dir, for `git add` in a worktree
        self.assertEqual(write[-4:], ["-m", "gpt-5", "--ignore-user-config", "-"])

    def test_cursor_modes(self):
        self.assertIn("stream-json", adapters.cursor_cmd(Path("/w"), "read", None, []))
        self.assertEqual(adapters.cursor_cmd(Path("/w"), "read", None, [])[-2:], ["--mode", "plan"])
        self.assertIn("--trust", adapters.cursor_cmd(Path("/w"), "read", None, []))   # fresh worktrees are untrusted
        self.assertIn("--force", adapters.cursor_cmd(Path("/w"), "check", None, []))
        self.assertEqual(adapters.cursor_cmd(Path("/w"), "write", None, [], resume="abc")[-2:], ["--resume", "abc"])

    def test_unknown_tool(self):
        with self.assertRaises(adapters.AgentError):
            adapters.run_agent(tool="gemini", prompt="", schema=SCHEMA, cwd=Path("."))


class ParseTest(unittest.TestCase):
    def test_claude_recorded_output(self):
        got = adapters.parse_claude((FIXTURES / "claude-print.json").read_text(), SCHEMA)
        self.assertEqual(got["files"], ["a.py"])

    def test_claude_recorded_stream(self):
        stream = (FIXTURES / "claude-stream.jsonl").read_text()
        self.assertGreater(len(stream.splitlines()), 3)  # one event per line
        got = adapters.parse_claude(stream, SCHEMA)
        self.assertEqual(got["files"], ["a.py"])
        self.assertEqual(got["note"], "Ran `git ls-files`: one tracked file, a.py. Nothing was edited.")

        with replaced_run(lambda cmd, cwd, timeout, log_path, stdin=None: subprocess.CompletedProcess(cmd, 0, stream, "")):
            answer = adapters.run_agent(tool="claude", prompt="x", schema=SCHEMA, cwd=Path("/tmp"), model="haiku")
        self.assertEqual(answer.pop("usage"), {
            "tool": "claude", "model": "claude-haiku-5-5", "durationMs": 6333, "inputTokens": 8, "outputTokens": 416,
            "cacheReadTokens": 67725, "cacheWriteTokens": 16725, "costUsd": 0.00423105, "contextWindow": 1000000,
            "exitCode": 0})
        self.assertEqual(answer, got)

    def test_claude_dying_mid_stream_reports_its_exit(self):
        cut = "".join((FIXTURES / "claude-stream.jsonl").read_text().splitlines(True)[:-1])
        with replaced_run(lambda cmd, cwd, timeout, log_path, stdin=None: subprocess.CompletedProcess(cmd, 1, cut, "API down")):
            with self.assertRaises(adapters.AgentError) as e:
                adapters.run_agent(tool="claude", prompt="x", schema=SCHEMA, cwd=Path("/tmp"))
        self.assertEqual(str(e.exception), "claude exited 1: API down")
        self.assertIsNone(adapters.result_event(cut))  # never a stray event in place of the result

    def test_claude_dying_after_init_reports_its_exit(self):
        init_only = (FIXTURES / "claude-stream.jsonl").read_text().splitlines(True)[0]
        with replaced_run(lambda cmd, cwd, timeout, log_path, stdin=None: subprocess.CompletedProcess(cmd, 1, init_only, "Error: auth expired")):
            with self.assertRaises(adapters.AgentError) as e:
                adapters.run_agent(tool="claude", prompt="x", schema=SCHEMA, cwd=Path("/tmp"))
        self.assertEqual(str(e.exception), "claude exited 1: Error: auth expired")
        self.assertIsNone(adapters.result_event(init_only))  # a lone init event is not the result

    def test_cursor_stream_without_result_prints_no_json(self):
        init_only = (FIXTURES / "cursor-stream.jsonl").read_text().splitlines(True)[0]
        self.assertIsNone(adapters.result_event(init_only))
        with self.assertRaises(adapters.AgentError) as e:
            adapters.parse_cursor(init_only)
        self.assertIn("printed no JSON", str(e.exception))

    def test_claude_usage_picks_the_main_model(self):
        event = {"type": "result", "modelUsage": {"claude-haiku-5-5": {"outputTokens": 10, "contextWindow": 200000},
                                                  "claude-opus-5-5": {"outputTokens": 900, "contextWindow": 1000000}}}
        self.assertEqual(adapters.claude_usage(event), {"model": "claude-opus-5-5", "contextWindow": 1000000})

    def test_claude_error(self):
        with self.assertRaises(adapters.AgentError):
            adapters.parse_claude(json.dumps({"type": "result", "subtype": "error_max_turns", "is_error": True}), SCHEMA)

    def test_extract_json_from_prose_and_fences(self):
        self.assertEqual(adapters.extract_json('Done.\n```json\n{"a": 1}\n```'), {"a": 1})
        self.assertEqual(adapters.extract_json('first {"a": 1} then {"b": {"c": 2}}'), {"b": {"c": 2}})
        self.assertIsNone(adapters.extract_json("no json here"))

    def test_codex_recorded_output(self):
        calls = []

        def fake_run(cmd, cwd, timeout, log_path, stdin=None):
            calls.append((cmd, stdin))
            Path(cmd[cmd.index("-o") + 1]).write_text((FIXTURES / "codex-last-message.json").read_text())

            return subprocess.CompletedProcess(cmd, 0, (FIXTURES / "codex-stream.jsonl").read_text(), "")

        with replaced_run(fake_run):
            got = adapters.run_agent(tool="codex", prompt="list files", schema=SCHEMA, cwd=Path("/tmp"), mode="read")
        usage = got.pop("usage")
        self.assertEqual(got, {"files": ["a.py"], "note": None})
        self.assertEqual(calls[0][1], "list files")
        # codex-stream.jsonl is built from codex's documented --json event shapes (thread.started,
        # item.completed, turn.completed); no codex login was available to record a successful run.
        self.assertEqual({k: usage[k] for k in ("tool", "inputTokens", "cacheReadTokens", "outputTokens", "exitCode")},
                         {"tool": "codex", "inputTokens": 12034, "cacheReadTokens": 9984, "outputTokens": 211, "exitCode": 0})
        self.assertNotIn("costUsd", usage)
        self.assertNotIn("model", usage)  # neither reported nor asked for
        self.assertIsInstance(usage["durationMs"], int)  # measured: codex reports no duration

    def test_codex_answer_from_events_without_out_file(self):
        def fake_run(cmd, cwd, timeout, log_path, stdin=None):
            return subprocess.CompletedProcess(cmd, 0, (FIXTURES / "codex-stream.jsonl").read_text(), "")

        with replaced_run(fake_run):
            got = adapters.run_agent(tool="codex", prompt="x", schema=SCHEMA, cwd=Path("/tmp"), mode="read", model="gpt-5")
        self.assertEqual(got["files"], ["a.py"])
        self.assertEqual(got["usage"]["model"], "gpt-5")  # the model the runner asked for

    def test_codex_failure_reason_from_events(self):
        # A real failed `codex exec --json` run: the reason is on stdout, stderr is empty.
        failed = (FIXTURES / "codex-failed-stream.jsonl").read_text()
        with replaced_run(lambda cmd, cwd, timeout, log_path, stdin=None: subprocess.CompletedProcess(cmd, 1, failed, "")):
            with self.assertRaises(adapters.AgentError) as e:
                adapters.run_agent(tool="codex", prompt="x", schema=SCHEMA, cwd=Path("/tmp"), mode="read")
        self.assertIn("organization must be verified", str(e.exception))
        self.assertEqual(adapters.codex_message(failed), "")  # an `error` item is not the agent's answer

    def test_cursor_parses_and_retries_once(self):
        replies = ['{"type":"result","is_error":false,"session_id":"s1","result":"I listed them, all good."}',
                   (FIXTURES / "cursor-print.json").read_text()]
        calls = []

        def fake_run(cmd, cwd, timeout, log_path, stdin=None):
            calls.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, replies[len(calls) - 1], "")

        with replaced_run(fake_run):
            got = adapters.run_agent(tool="cursor", prompt="list files", schema=SCHEMA, cwd=Path("/tmp"), mode="check")
        self.assertEqual(got["files"], ["a.py"])
        self.assertIn("matching this JSON Schema", calls[0][-1])
        self.assertIn("--resume", calls[1])

    def test_cursor_recorded_stream_and_retry_usage(self):
        stream = (FIXTURES / "cursor-stream.jsonl").read_text()
        no_json = stream.replace('\\n\\n{\\"files\\": [\\"a.py\\"], \\"note\\": null}', "")
        self.assertNotEqual(no_json, stream)
        replies = [no_json, stream]
        calls = []

        def fake_run(cmd, cwd, timeout, log_path, stdin=None):
            calls.append(cmd)
            return subprocess.CompletedProcess(cmd, 0, replies[len(calls) - 1], "")

        with replaced_run(fake_run):
            got = adapters.run_agent(tool="cursor", prompt="list files", schema=SCHEMA, cwd=Path("/tmp"), mode="check")
        self.assertEqual(calls[1][calls[1].index("--resume") + 1], "00000000-0000-0000-0000-000000000000")
        self.assertEqual(got.pop("usage"), {  # both calls summed
            "tool": "cursor", "model": "Grok 4.7 256K High Fast", "durationMs": 2 * 11712, "inputTokens": 2 * 22842,
            "outputTokens": 2 * 627, "cacheReadTokens": 2 * 11136, "cacheWriteTokens": 0, "exitCode": 0})
        self.assertEqual(got, {"files": ["a.py"], "note": None})

    def test_cursor_gives_up_after_retry(self):
        bad = '{"type":"result","is_error":false,"session_id":"s1","result":"no json"}'
        with replaced_run(lambda cmd, cwd, timeout, log_path, stdin=None: subprocess.CompletedProcess(cmd, 0, bad, "")):
            with self.assertRaises(adapters.AgentError):
                adapters.run_agent(tool="cursor", prompt="x", schema=SCHEMA, cwd=Path("/tmp"))


class RunTest(unittest.TestCase):
    """The real process call, with a small Python child instead of an agent."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.log = self.tmp / "T-1.plan.log"

    def stdout_part(self) -> str:
        """The log after its header (the header holds the child's code, which names both lines)."""
        return self.log.read_text().partition("--- stdout")[2] if self.log.is_file() else ""

    def wait_for(self, check, seconds=10.0):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if check():
                return True
            time.sleep(0.02)
        return False

    def test_log_grows_while_the_agent_runs(self):
        go = self.tmp / "go"
        child = ("import os, sys, time\n"
                 "print(sys.stdin.read().strip(), flush=True)\n"
                 f"while not os.path.exists({str(go)!r}): time.sleep(0.01)\n"
                 "print('two')\n"
                 "print('oops', file=sys.stderr)\n")
        box = {}
        worker = threading.Thread(target=lambda: box.update(out=adapters.run(
            [sys.executable, "-c", child], self.tmp, 60, self.log, stdin="one")))
        worker.start()
        try:
            self.assertTrue(self.wait_for(lambda: "\none\n" in self.stdout_part()),
                            "the first line never reached the log while the agent ran")
            self.assertNotIn("two", self.stdout_part())
        finally:
            go.touch()
            worker.join(30)
        out = box["out"]
        self.assertEqual((out.returncode, out.stdout, out.stderr), (0, "one\ntwo\n", "oops\n"))
        log = self.log.read_text()
        self.assertTrue(log.startswith(f"$ {sys.executable} -c"))
        self.assertIn("--- stdout\none\ntwo\n--- stderr\noops\n", log)

    def test_timeout_raises_and_keeps_the_partial_log(self):
        child = "import time\nprint('partial', flush=True)\ntime.sleep(30)\n"
        started = time.monotonic()
        with self.assertRaises(adapters.AgentError) as e:
            adapters.run([sys.executable, "-c", child], self.tmp, 1, self.log)
        self.assertIn("timed out", str(e.exception))
        self.assertLess(time.monotonic() - started, 20)
        log = self.log.read_text()
        self.assertIn("partial", log)
        self.assertIn("--- timed out", log)

    def test_missing_tool(self):
        with self.assertRaises(adapters.AgentError) as e:
            adapters.run(["no-such-agent-cli-xyz"], self.tmp, 5, self.log)
        self.assertIn("is not installed", str(e.exception))


class replaced_run:
    """Swap adapters.run for a fake for the length of a with block."""

    def __init__(self, fake):
        self.fake = fake

    def __enter__(self):
        self.orig, adapters.run = adapters.run, self.fake

    def __exit__(self, *exc):
        adapters.run = self.orig


if __name__ == "__main__":
    unittest.main()
