"""Run one agent stage headless in Claude Code, Codex or Cursor and return its JSON result.

`mode` sets what the agent may do in its worktree:

    read   look only (plan, handoff)
    check  look and run commands such as tests, but not edit (review)
    write  edit and run commands (implement, fix)

Each tool's own permission system enforces as much of that as it can; the runner also
fingerprints the worktree around `check` stages.

Each tool streams its events (one JSON object per line) into the stage's log while it runs, so
the panel can show what a running agent is doing. The answer comes back with a `usage` object
holding what the tool reported (tokens, cost, model) plus the exit code and the duration; fields a
tool does not report are left out, never guessed.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import tempfile
import threading
import time
from pathlib import Path

TOOLS = ("claude", "codex", "cursor")


class AgentError(RuntimeError):
    pass


class AgentStopped(AgentError):
    """The run asked for this agent to end. The result is not saved, so a resume runs the stage again."""


def missing_keys(result, schema: dict) -> list[str]:
    if not isinstance(result, dict):
        return ["(not an object)"]
    return [k for k in schema.get("required", []) if k not in result]


def extract_json(text: str):
    """The last JSON object in a reply that may wrap it in prose or a code fence."""
    text = (text or "").strip()
    try:
        return json.loads(text)
    except ValueError:
        pass
    decoder, found, i = json.JSONDecoder(), None, 0
    while (i := text.find("{", i)) != -1:
        try:
            obj, length = decoder.raw_decode(text[i:])
        except ValueError:
            i += 1
            continue
        if isinstance(obj, dict):
            found = obj
        i += length  # skip the whole object, so a nested one never wins over its parent
    return found


JOIN_SECONDS = 5  # how long to wait for the output readers once the process has ended


def _kill(proc: subprocess.Popen) -> None:
    """End the agent and anything it started (it runs in its own process group)."""
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


class Live:
    """The agent processes a run has started, so a stop can end them before they finish.

    A process is registered under the ticket id taken from its log name (`<id>.<label>.log`).
    `kill(None)` ends every one of them; `kill({"3"})` ends that ticket's only."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._rows: dict[int, list] = {}  # pid -> [ticket id or None, proc, stop was asked]

    def add(self, ticket: str | None, proc: subprocess.Popen) -> None:
        with self._lock:
            self._rows[proc.pid] = [ticket, proc, False]

    def discard(self, proc: subprocess.Popen) -> bool:
        """Drop the process and say whether a stop had asked for it to end."""
        with self._lock:
            row = self._rows.pop(proc.pid, None)
            return bool(row and row[2])

    def count(self) -> int:
        with self._lock:
            return len(self._rows)

    def kill(self, tickets: set[str] | None) -> None:
        with self._lock:
            victims = [row for row in self._rows.values() if tickets is None or row[0] in tickets]
            for row in victims:
                row[2] = True
            procs = [row[1] for row in victims]
        for proc in procs:
            _kill(proc)


live = Live()


def run(cmd: list[str], cwd: Path, timeout: int, log_path: Path | None, stdin: str | None = None) -> subprocess.CompletedProcess:
    """Run one agent process. Its stdout goes into the log line by line as it arrives (stderr
    follows once it ends), so the log of a running agent shows what it is doing. On a timeout the
    process group is killed and the partial log stays on disk."""
    log = open(log_path, "a", encoding="utf-8") if log_path else None
    lock = threading.Lock()

    def write(text: str) -> None:
        with lock:
            if log and not log.closed:  # a reader left running past the end must not write to a closed log
                log.write(text)
                log.flush()

    write(f"$ {' '.join(cmd[:12])}{' …' if len(cmd) > 12 else ''}\n--- stdout\n")
    ticket = log_path.name.split(".", 1)[0] if log_path else None
    try:
        proc = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8", errors="replace", start_new_session=True,
                                env={**os.environ, "AGENT_LOOP": "1"})
    except FileNotFoundError as e:
        if log:
            log.close()
        raise AgentError(f"{cmd[0]} is not installed") from e
    live.add(ticket, proc)
    stopped = False
    out_lines: list[str] = []
    err_parts: list[str] = []

    def read_out():
        for line in proc.stdout:
            out_lines.append(line)
            write(line)

    def read_err():
        err_parts.append(proc.stderr.read())

    def feed():
        try:
            if stdin:
                proc.stdin.write(stdin)
            proc.stdin.close()
        except (BrokenPipeError, OSError):
            pass  # the agent ended before reading its prompt; its exit code says why

    threads = [threading.Thread(target=f, daemon=True) for f in (feed, read_out, read_err)]
    for t in threads:
        t.start()
    timed_out = False
    try:
        proc.wait(timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        _kill(proc)
        proc.wait()
    except BaseException:  # e.g. Ctrl-C when called on the main thread: the agent is in its own session
        _kill(proc)
        raise
    finally:
        for t in threads:
            t.join(JOIN_SECONDS)  # bounded: a grandchild may hold the pipes open
        if not timed_out and any(t.is_alive() for t in threads):
            _kill(proc)  # the agent exited but something it started still holds the pipes
        for pipe, reader in ((proc.stdout, threads[1]), (proc.stderr, threads[2])):
            if not reader.is_alive():
                pipe.close()
        stdout, stderr = "".join(out_lines), "".join(err_parts)
        if out_lines and not stdout.endswith("\n"):
            write("\n")
        write(("--- timed out\n" if timed_out else "") + f"--- stderr\n{stderr}\n")
        if log:
            with lock:
                log.close()
        stopped = live.discard(proc)
    if stopped:
        raise AgentStopped("stopped")
    if timed_out:
        raise AgentError(f"{cmd[0]} timed out after {timeout // 60} min")
    return subprocess.CompletedProcess(cmd, proc.returncode, stdout, stderr)


def events(stdout: str) -> list[dict]:
    """The JSON objects in a JSON-lines stream; other lines are skipped."""
    found = []
    for line in (stdout or "").splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            if isinstance(obj, dict):
                found.append(obj)
    return found


def result_event(stdout: str):
    """The final `result` event of a stream-json output, or the single JSON object of the older
    one-object output. A stream that ended before its result event gives None, not a stray event."""
    found = events(stdout)
    for event in reversed(found):
        if event.get("type") == "result":
            return event
    if len(found) > 1:
        return None
    one_object = extract_json(stdout)
    # A lone stream event (claude's `system/init` when the CLI died right after startup) is not a result.
    if isinstance(one_object, dict) and one_object.get("type") not in (None, "result"):
        return None
    return one_object


def usage_of(tool: str, returncode: int, started: float, reported: dict, model: str | None) -> dict:
    """The `usage` saved with an answer: what the tool reported, the exit code, the duration (the
    tool's own figure, else the measured wall time) and the model (reported, else the one the
    runner asked for)."""
    usage = {"tool": tool}
    if reported.get("model") or model:
        usage["model"] = reported.get("model") or model
    usage["durationMs"] = reported.get("durationMs", round((time.monotonic() - started) * 1000))
    usage.update({k: v for k, v in reported.items() if k not in ("model", "durationMs") and v is not None})
    usage["exitCode"] = returncode
    return usage


def git_common_dir(cwd: Path) -> str | None:
    out = subprocess.run(["git", "-C", str(cwd), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                         capture_output=True, text=True)
    return out.stdout.strip() or None


# --- Claude Code ------------------------------------------------------------------

def claude_cmd(schema: dict, mode: str, model: str | None, extra: list[str]) -> list[str]:
    # stream-json writes one event per line as the agent works; with -p it needs --verbose.
    cmd = ["claude", "-p", "--output-format", "stream-json", "--verbose", "--json-schema", json.dumps(schema), "--permission-mode", "auto"]
    if mode != "write":
        cmd += ["--disallowedTools", "Edit", "Write", "NotebookEdit"]
    if model:
        cmd += ["--model", model]
    return cmd + extra


def parse_claude(stdout: str, schema: dict) -> dict:
    data = result_event(stdout)
    if not isinstance(data, dict):
        raise AgentError(f"claude printed no JSON: {stdout[-300:]}")
    if data.get("is_error") or data.get("subtype") not in (None, "success"):
        raise AgentError(f"claude failed: {data.get('subtype')}: {str(data.get('result'))[:300]}")
    result = data.get("structured_output")
    if result is None:
        result = extract_json(data.get("result", ""))
    if missing_keys(result, schema):
        raise AgentError(f"claude result missing {missing_keys(result, schema)}")
    return result


def claude_usage(event: dict) -> dict:
    """Usage from claude's result event. `model` is the model in `modelUsage` with the most output
    tokens (a run that also used a helper model reports both)."""
    if not isinstance(event, dict):
        return {}
    tokens = event.get("usage") or {}
    models = event.get("modelUsage") or {}
    got = {"durationMs": event.get("duration_ms"), "inputTokens": tokens.get("input_tokens"),
           "outputTokens": tokens.get("output_tokens"), "cacheReadTokens": tokens.get("cache_read_input_tokens"),
           "cacheWriteTokens": tokens.get("cache_creation_input_tokens"), "costUsd": event.get("total_cost_usd")}
    if models:
        name = max(models, key=lambda m: (models[m] or {}).get("outputTokens") or 0)
        got["model"] = name
        got["contextWindow"] = (models[name] or {}).get("contextWindow")
    return {k: v for k, v in got.items() if v is not None}


def run_claude(prompt, schema, cwd, mode, model, timeout, log_path, extra) -> dict:
    started = time.monotonic()
    out = run(claude_cmd(schema, mode, model, extra), cwd, timeout, log_path, stdin=prompt)
    if out.returncode and result_event(out.stdout) is None:  # died before its result event
        raise AgentError(f"claude exited {out.returncode}: {out.stderr.strip()[-300:]}")
    answer = parse_claude(out.stdout, schema)
    return {**answer, "usage": usage_of("claude", out.returncode, started, claude_usage(result_event(out.stdout)), model)}


# --- Codex --------------------------------------------------------------------

def codex_cmd(cwd: Path, schema_file: str, out_file: str, mode: str, model: str | None, extra: list[str]) -> list[str]:
    # --json prints the run's events to stdout as JSON lines; the answer still comes from the -o file.
    cmd = ["codex", "exec", "--json", "-C", str(cwd), "--output-schema", schema_file, "-o", out_file, "--ephemeral",
           "--color", "never"]
    if mode == "read":
        cmd += ["-s", "read-only"]
    else:
        cmd += ["-s", "workspace-write"]
        common = git_common_dir(cwd)
        if common:  # `git add` in a worktree writes the index under <common>/worktrees/<name>/
            cmd += ["--add-dir", common]
    if model:
        cmd += ["-m", model]
    return cmd + extra + ["-"]


def codex_message(stdout: str) -> str:
    """The text of codex's last agent message in its --json event stream."""
    for event in reversed(events(stdout)):
        item = event.get("item") or {}
        if event.get("type") == "item.completed" and item.get("type") == "agent_message":
            return item.get("text") or ""
    return ""


def codex_failure(stdout: str) -> str | None:
    """Why codex failed, from its event stream (it reports errors there, not on stderr)."""
    for event in reversed(events(stdout)):
        if event.get("type") == "turn.failed":
            return (event.get("error") or {}).get("message")
        if event.get("type") == "error":
            return event.get("message")
    return None


def codex_usage(stdout: str) -> dict:
    """Token counts from codex's turn.completed events (summed if there are several). Codex
    reports no cost and no duration."""
    got: dict = {}
    for event in events(stdout):
        if event.get("type") == "turn.completed" and isinstance(event.get("usage"), dict):
            u = event["usage"]
            for key, name in (("input_tokens", "inputTokens"), ("cached_input_tokens", "cacheReadTokens"),
                              ("output_tokens", "outputTokens")):
                if isinstance(u.get(key), int):
                    got[name] = got.get(name, 0) + u[key]
    return got


def run_codex(prompt, schema, cwd, mode, model, timeout, log_path, extra) -> dict:
    started = time.monotonic()
    with tempfile.TemporaryDirectory() as tmp:
        schema_file, out_file = os.path.join(tmp, "schema.json"), os.path.join(tmp, "out.json")
        Path(schema_file).write_text(json.dumps(schema))
        out = run(codex_cmd(cwd, schema_file, out_file, mode, model, extra), cwd, timeout, log_path, stdin=prompt)
        text = Path(out_file).read_text() if Path(out_file).is_file() else ""
    if out.returncode:
        reason = (codex_failure(out.stdout) or "")[:300] or out.stderr.strip()[-300:]
        raise AgentError(f"codex exited {out.returncode}: {reason}")
    text = text or codex_message(out.stdout)
    result = extract_json(text)
    if missing_keys(result, schema):
        raise AgentError(f"codex result missing {missing_keys(result, schema)}: {text[-300:]}")
    return {**result, "usage": usage_of("codex", out.returncode, started, codex_usage(out.stdout), model)}


# --- Cursor ---------------------------------------------------------------------

def cursor_cmd(cwd: Path, mode: str, model: str | None, extra: list[str], resume: str | None = None) -> list[str]:
    # --trust: the runner made this worktree from the user's own repository, and headless Cursor
    # refuses any folder not trusted before.
    cmd = ["cursor-agent", "-p", "--output-format", "stream-json", "--trust", "--workspace", str(cwd)]
    cmd += ["--mode", "plan"] if mode == "read" else ["--force"]
    if model:
        cmd += ["--model", model]
    if resume:
        cmd += ["--resume", resume]
    return cmd + extra


def cursor_prompt(prompt: str, schema: dict) -> str:
    return (f"{prompt}\n\n## Reply format\n\nEnd your reply with only a JSON object (no code fence, no prose after it) "
            f"matching this JSON Schema:\n\n{json.dumps(schema)}\n")


def parse_cursor(stdout: str) -> tuple[object, str | None]:
    data = result_event(stdout)
    if not isinstance(data, dict):
        raise AgentError(f"cursor-agent printed no JSON: {stdout[-300:]}")
    if data.get("is_error"):
        raise AgentError(f"cursor-agent failed: {str(data.get('result'))[:300]}")
    return extract_json(data.get("result", "")), data.get("session_id")


def cursor_usage(stdout: str) -> dict:
    """Usage from cursor-agent's stream: the model from its init event, the duration and tokens
    from its result event (it reports no cost)."""
    got: dict = {}
    for event in events(stdout):
        if event.get("type") == "system" and event.get("subtype") == "init" and event.get("model"):
            got["model"] = event["model"]
    event = result_event(stdout)
    if isinstance(event, dict):
        if isinstance(event.get("duration_ms"), int):
            got["durationMs"] = event["duration_ms"]
        tokens = event.get("usage") or {}
        for key in ("inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"):
            if isinstance(tokens.get(key), int):
                got[key] = tokens[key]
    return got


def add_usage(first: dict, second: dict) -> dict:
    """Two calls' usage as one: numbers summed, the rest from the later call."""
    both = {**first, **second}
    for key, value in first.items():
        if isinstance(value, (int, float)) and isinstance(second.get(key), (int, float)):
            both[key] = value + second[key]
    return both


def run_cursor(prompt, schema, cwd, mode, model, timeout, log_path, extra) -> dict:
    started = time.monotonic()
    out = run(cursor_cmd(cwd, mode, model, extra) + [cursor_prompt(prompt, schema)], cwd, timeout, log_path)
    if out.returncode:
        raise AgentError(f"cursor-agent exited {out.returncode}: {(out.stderr or out.stdout).strip()[-300:]}")
    result, session = parse_cursor(out.stdout)
    reported = cursor_usage(out.stdout)
    if "durationMs" not in reported:
        reported["durationMs"] = round((time.monotonic() - started) * 1000)
    if missing_keys(result, schema) and session:
        retry = ("Your last reply did not end with a valid JSON object. Reply now with only the JSON object, "
                 f"matching this schema:\n\n{json.dumps(schema)}")
        again = time.monotonic()
        out = run(cursor_cmd(cwd, mode, model, extra, resume=session) + [retry], cwd, timeout, log_path)
        result, _ = parse_cursor(out.stdout)
        second = cursor_usage(out.stdout)
        second.setdefault("durationMs", round((time.monotonic() - again) * 1000))
        reported = add_usage(reported, second)
    if missing_keys(result, schema):
        raise AgentError(f"cursor-agent result missing {missing_keys(result, schema)}")
    return {**result, "usage": usage_of("cursor", out.returncode, started, reported, model)}


RUNNERS = {"claude": run_claude, "codex": run_codex, "cursor": run_cursor}


def run_agent(*, tool: str, prompt: str, schema: dict, cwd: Path, mode: str = "write", model: str | None = None,
              timeout: int = 1800, log_path: Path | None = None, extra_args: list[str] | None = None, **_) -> dict:
    if tool not in RUNNERS:
        raise AgentError(f"Unknown agent tool {tool!r}; use one of {', '.join(TOOLS)}")
    return RUNNERS[tool](prompt, schema, Path(cwd), mode, model, timeout, log_path, list(extra_args or []))
