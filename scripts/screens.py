"""The screen model: the panel's screens as plain data, for every renderer but the panel.

A `Session` is one window's view of a project's state folder: the web dashboard keeps one per
browser tab, the terminal UI one per terminal. It returns the current screen, takes key presses and
clicks, and refreshes. It draws nothing, and it never reads files or runs processes itself: runs come
from its reader (`RunReader`, over `runmodel`), the time from its clock, and actions will go through
its command runner. Tests replace any of the three.

A screen is JSON-able data:

    screen  = {shape, title, header: [line], sections: [section], focus: key | None, notice,
               keys: [{key, label}], pending, filter, help, live}
    line    = [cell]
    cell    = {text, tone?, bold?, drop?}
    section = {key, title, rows: [row]}
    row     = {key, cells: [cell], bar?: {done, total, tone?, running?}, children: [row],
               focusable, link, actions}

Tones are a fixed set: accent, ok, warning, error, dim. `drop` says what a narrow view leaves out
first: 1 cost, 2 tokens, 3 the context bar, 4 the model; a cell without it always shows. A cell
that can drop carries its own separator, so the cells left always read as one line.

The wording is the panel's (`panel/hooks/views.tsx`), ported one for one: keep the two in step until
the panel renders these screens too. Standard library only.
"""

from __future__ import annotations

import json
import sys
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
import runmodel  # noqa: E402
from runmodel import js_round, short  # noqa: E402

SHAPE = "screen-1"
RUNS_EVERY_MS = 3000  # how often a session looks for a newer run

# What a narrow view drops, first to last.
DROP_COST, DROP_TOKENS, DROP_CONTEXT, DROP_MODEL = 1, 2, 3, 4

LIVENESS_TONE = {"running": "accent", "quiet": "warning", "stopped": "error", "finished": "ok"}

EMPTY_TEXT = ("No supersprint run in this project yet. Start one with the sprint skill or "
              "`supersprint.py run --detach`; this page updates when one starts.")

DOWN = {"j", "ArrowDown", "Down", "Tab", "down"}
UP = {"k", "ArrowUp", "Up", "Shift+Tab", "BackTab", "up"}


# --- the cells -----------------------------------------------------------------------------------

def cell(text: str, tone: str | None = None, drop: int | None = None, bold: bool = False) -> dict:
    c = {"text": text}
    if tone:
        c["tone"] = tone
    if drop:
        c["drop"] = drop
    if bold:
        c["bold"] = True
    return c


def row(key: str, cells: list[dict], children: list[dict] | None = None, focusable: bool = False, bar: dict | None = None) -> dict:
    r = {"key": key, "cells": cells, "children": children or [], "focusable": focusable, "link": None, "actions": []}
    if bar is not None:
        r["bar"] = bar
    return r


def text_of(cells: list[dict]) -> str:
    """The cells as one line, nothing dropped."""
    return "".join(c["text"] for c in cells)


# --- the panel's wording (views.tsx) -------------------------------------------------------------

def elapsed(s: dict) -> str:
    """The run's elapsed time in the header: 7m28s, 36m20s, 1h02m."""
    end = s.get("finishedMs") or (s["lastChangeMs"] if s["liveness"] == "stopped" else s["nowMs"])
    sec = max(0, js_round((end - s["startedMs"]) / 1000))
    m = sec // 60
    if m >= 60:
        return f"{m // 60}h{m % 60:02d}m"
    return f"{sec}s" if sec < 60 else f"{m}m{sec % 60:02d}s"


def tokens(n: float) -> str:
    """840, 41k, 1.2M."""
    if n < 1000:
        return str(int(n))
    if n < 1_000_000:
        return f"{js_round(n / 1000)}k"
    text = fixed(n / 1_000_000, 1)
    return (text[:-2] if text.endswith(".0") else text) + "M"


def fixed(x: float, digits: int) -> str:
    """Number.toFixed: an exact tie rounds up (0.125 -> 0.13), where Python's format rounds to even."""
    return str(Decimal(x + 0.0).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP))


def cost(usd: float) -> str:
    return "<$0.01" if 0 < usd < 0.01 else f"${fixed(usd, 2)}"


def spend(u: dict) -> list[dict]:
    """The run's reported spend as cells, each with its leading separator: ` · 1.2M tok`, ` · $3.41`.
    None before any agent reported."""
    if not u.get("agents"):
        return []
    out = [cell(f" · {tokens(u['tokens'])} tok", "dim", DROP_TOKENS)]
    if u.get("costUsd") is not None:
        out.append(cell(f" · {cost(u['costUsd'])}", "dim", DROP_COST))
    return out


def context_bar(pct: float) -> str:
    """How full an agent's context is: `▓▓▓░░ 61%`."""
    cells = 5
    full = max(0, min(cells, js_round((pct / 100) * cells)))
    return f"{'▓' * full}{'░' * (cells - full)} {pct}%"


def icon(t: dict) -> str:
    status = t["status"]
    if status == "stopped":
        return "■"
    if status in ("ready", "planned"):
        return "✔"
    if status == "needs-human":
        return "✖"
    if status == "deferred":
        return "↷"
    return "⏸" if t["stage"] == "waiting" else "●"


def tone(t: dict) -> str:
    status = t["status"]
    if status == "stopped":
        return "warning"
    if status in ("ready", "planned"):
        return "ok"
    if status == "needs-human":
        return "error"
    if status == "deferred" or t["stage"] == "waiting":
        return "warning"
    return "accent"


def detail(t: dict, s: dict) -> str:
    """What the ticket is doing now: the agents running with how long, whom it waits for, or its
    outcome; then the size of its change and its fix rounds."""
    if t["phase"] == "Done":
        now = t["why"] or t["status"]
    elif t["stage"] == "waiting":
        wait = next((x for x in t["steps"] if x["state"] == "waiting"), None)
        now = (t["why"] or "waiting") + (f" · {short(s['nowMs'] - wait['startMs'])}" if wait else "")
    elif t["running"]:
        now = ", ".join(f"{a['label']} {short(s['nowMs'] - a['startMs'])}" for a in t["running"])
    else:
        now = f"stopped at {t['stage']}" if s["liveness"] == "stopped" else t["stage"]
    rounds = t.get("rounds") or 0
    return (now + (f" · {t['diff']}" if t.get("diff") else "")
            + (f" · {rounds} fix round{'s' if rounds > 1 else ''}" if rounds else ""))


GLYPH = {"done": "✔", "running": "●", "waiting": "⏸", "failed": "✖"}


def strip(t: dict, s: dict) -> list[dict]:
    """The ticket's strip: each step with its duration, the current one counting up, as cells. Its
    tokens and cost can drop; the parentheses go with the last part that shows inside them."""
    out: list[dict] = []
    for i, step in enumerate(t["steps"]):
        end = step["endMs"] if step.get("endMs") is not None else s["nowMs"]
        marks = f" {'●' * step['marks']['done']}{'○' * (step['marks']['total'] - step['marks']['done'])}" if step.get("marks") else ""
        name = f"{step['name']} for {step['note']}" if step.get("note") else step["name"]
        head = f"{' → ' if i else ''}{GLYPH[step['state']]} {name}{marks} {short(end - step['startMs'])}"
        about = step.get("reason") if step["state"] == "failed" else step.get("result")
        inner: list[tuple[str, int | None]] = [(about, None)] if about else []
        if step.get("tokens"):
            inner.append((f"{tokens(step['tokens'])} tok", DROP_TOKENS))
        if step.get("costUsd") is not None:
            inner.append((cost(step["costUsd"]), DROP_COST))
        out.append(cell(head, "dim"))
        if inner:
            closing = None if any(d is None for _, d in inner) else max(d for _, d in inner)
            for j, (text, drop) in enumerate(inner):
                out.append(cell(f"{' (' if j == 0 else ' · '}{text}", "dim", drop))
            out.append(cell(")", "dim", closing))
    return out


def agent_line(a: dict, s: dict) -> list[dict]:
    """One running agent under its ticket: label, tool and model, how long, what it does, its
    context. The model and the context bar can drop."""
    out = [cell(a["label"])]
    if a.get("tool"):
        out.append(cell(f" · {a['tool']}"))
        if a.get("model"):
            out.append(cell(f" {a['model']}", drop=DROP_MODEL))
    elif a.get("model"):
        out.append(cell(f" · {a['model']}", drop=DROP_MODEL))
    out.append(cell(f" · {short(s['nowMs'] - a['startMs'])}"))
    if a.get("action"):
        out.append(cell(f" · {a['action']}"))
    if a.get("contextPct") is not None:
        out.append(cell(f" · ctx {context_bar(a['contextPct'])}", drop=DROP_CONTEXT))
    elif a.get("contextTokens") is not None:
        out.append(cell(f" · ctx {tokens(a['contextTokens'])}", drop=DROP_CONTEXT))
    return out


def phase_mark(p: dict, s: dict) -> dict:
    """A finished phase is ok. The phase a ticket is in right now is accent, and when nothing in it
    has finished yet its bar runs, so an empty 0/1 does not look idle. A stopped run stays still."""
    is_done = p["total"] > 0 and p["done"] == p["total"]
    live = s["liveness"] in ("running", "quiet")
    is_active = not is_done and live and any(t["phase"] == p["name"] for t in s["tickets"])
    bar = {"done": p["done"], "total": p["total"]}
    if is_done:
        bar["tone"] = "ok"
    elif is_active:
        bar["tone"] = "accent"
    if is_active and p["done"] == 0:
        bar["running"] = True
    return bar


# --- the screens ---------------------------------------------------------------------------------

def ticket_key(tid: str) -> str:
    return f"t:{tid}"


def agent_key(tid: str, label: str) -> str:
    return f"a:{tid}:{label}"


def ticket_row(t: dict, s: dict) -> dict:
    cells = [cell(f"{icon(t)} ", tone(t)), cell(t["ref"], bold=True), cell(f" {t['name']} "), cell(f"· {detail(t, s)}", "dim")]
    if t["risk"] == "high":
        cells.append(cell(" · high risk", "warning"))
    children = []
    if t["steps"]:
        children.append(row(f"{ticket_key(t['id'])}:strip", strip(t, s)))
    n = len(t["running"])
    for i, a in enumerate(t["running"]):
        children.append(row(agent_key(t["id"], a["label"]),
                            [cell("└ " if i == n - 1 else "├ ", "dim"), cell("● ", "accent"), *agent_line(a, s)], focusable=True))
    return row(ticket_key(t["id"]), cells, children, focusable=True)


def run_screen(s: dict) -> dict:
    header = [cell(s["livenessLabel"], LIVENESS_TONE.get(s["liveness"])), cell(f" · {elapsed(s)}", "dim")]
    if s.get("estimateMs"):
        header.append(cell(f" · ~{short(s['estimateMs'])} left", "dim"))
    header += spend(s["usage"])
    if s.get("tools"):
        header.append(cell(f" · {s['tools']}", "dim"))
    progress = s["progress"]
    sections = [
        {"key": "run", "title": "", "rows": [
            row("run", [cell("Run"), cell(f" {progress['done']}/{progress['total']} steps", "dim")],
                bar={"done": progress["done"], "total": progress["total"]})]},
        {"key": "phases", "title": "Phases", "rows": [
            row(f"p:{p['name']}", [cell(p["name"]), cell(f" {p['done']}/{p['total']}", "dim")], bar=phase_mark(p, s))
            for p in s["phases"]]},
        {"key": "tickets", "title": f"Tickets · {len(s['tickets'])}", "rows": [ticket_row(t, s) for t in s["tickets"]]},
    ]
    if s["log"]:
        sections.append({"key": "log", "title": "", "rows": [row(f"l:{i}", [cell(line, "dim")]) for i, line in enumerate(s["log"])]})
    return screen(f"run {s['runId']}", [header], sections, live=s["liveness"] in ("running", "quiet"))


def screen(title: str, header: list[list[dict]], sections: list[dict], live: bool = False) -> dict:
    return {"shape": SHAPE, "title": title, "header": header, "sections": sections, "focus": None, "notice": "",
            "keys": [], "pending": None, "filter": "", "help": None, "live": live}


def message_screen(title: str, text: str) -> dict:
    return screen(title, [], [{"key": "message", "title": "", "rows": [row("message", [cell(text, "dim")])]}])


def focusable(rows: list[dict]) -> list[str]:
    """The keys the focus moves over, in the order they are drawn."""
    out = []
    for r in rows:
        if r["focusable"]:
            out.append(r["key"])
        out += focusable(r["children"])
    return out


# --- the reader: the run model, behind one seam ----------------------------------------------------

class RunReader:
    """A session's way to the project's runs: `runmodel` over `<state>/runs`, with one builder kept
    across refreshes so a rebuild reuses what did not change. `alive` and `git` are the run model's
    seams. A run whose run.json does not parse reads as None, so the session can say so, even when
    the builder still remembers its last good parse."""

    def __init__(self, state_dir: Path, alive: Callable[[object], bool] | None = None,
                 git: Callable[[list[str]], tuple[int, str]] | None = None):
        self.runs_dir = Path(state_dir) / "runs"
        self.alive = alive
        self.builder = runmodel.Builder(git)
        self._checked: dict[str, tuple[tuple[int, int], bool]] = {}

    def runs(self) -> list[str]:
        return runmodel.runs(self.runs_dir)

    def _readable(self, path: Path) -> bool:
        try:
            st = path.stat()
        except OSError:
            return False
        sig = (st.st_mtime_ns, st.st_size)
        known = self._checked.get(str(path))
        if known and known[0] == sig:
            return known[1]
        try:
            ok = isinstance(json.loads(path.read_text(encoding="utf-8")), dict)
        except (OSError, ValueError, UnicodeDecodeError, RecursionError):
            ok = False
        self._checked[str(path)] = (sig, ok)
        return ok

    def snapshot(self, run_id: str, now_ms: int) -> dict | None:
        run_dir = self.runs_dir / run_id
        if not self._readable(run_dir / "run.json"):
            return None
        return runmodel.read(run_dir, now_ms, self.alive, self.builder)


# --- the session ---------------------------------------------------------------------------------

class Session:
    """One window's view: the screen shown, the focus, the run it follows."""

    def __init__(self, state_dir: Path, clock: Callable[[], int] = runmodel.clock,
                 run_command: Callable | None = None, reader: RunReader | None = None):
        self.state_dir = Path(state_dir)
        self.clock = clock
        self.run_command = run_command  # for the actions, which come later
        self.reader = reader or RunReader(self.state_dir)
        self.run_id: str | None = None
        self.picked_at: int | None = None
        self.last_good: dict | None = None  # the last snapshot of run_id that could be read
        self.focus: str | None = None
        self.rows: list[str] = []
        self._screen: dict = {}
        self._json = ""
        self.refresh()

    def screen(self) -> dict:
        return self._screen

    def refresh(self) -> bool:
        """Read again, through the reader, what changed; True when the screen changed."""
        now = self.clock()
        if self.picked_at is None or now - self.picked_at >= RUNS_EVERY_MS or self.run_id is None:
            self.picked_at = now
            runs = self.reader.runs()
            newest = runs[-1] if runs else None
            if newest != self.run_id:
                self.run_id, self.last_good = newest, None
        notice = ""
        if self.run_id is None:
            base = message_screen("supersprint", EMPTY_TEXT)
        else:
            snap = self.reader.snapshot(self.run_id, now)
            if snap is not None:
                self.last_good = snap
                base = run_screen(snap)
            elif self.last_good is not None:
                base = run_screen(self.last_good)
                notice = f"Run {self.run_id} can't be read right now; this is the last good view."
            else:
                base = message_screen(f"run {self.run_id}", f"Run {self.run_id} can't be read: its run.json is damaged.")
        base["notice"] = notice
        self.rows = focusable([r for sec in base["sections"] for r in sec["rows"]])
        if self.focus not in self.rows:
            fallback = ticket_key(self.focus.split(":")[1]) if self.focus and self.focus.startswith("a:") else None
            self.focus = fallback if fallback in self.rows else None
        return self._show(base)

    def _show(self, base: dict) -> bool:
        base["focus"] = self.focus
        base["keys"] = [{"key": "j/k", "label": "move"}] if self.rows else []
        text = json.dumps(base, sort_keys=True, ensure_ascii=False)
        changed = text != self._json
        self._screen, self._json = base, text
        return changed

    def press(self, key: str) -> dict:
        """A key, as the browser names it (`j`, `ArrowDown`, `Shift+Tab`); the screen after it."""
        delta = 1 if key in DOWN else -1 if key in UP else 0
        if delta and self.rows:
            at = self.rows.index(self.focus) if self.focus in self.rows else -1
            if at < 0:
                self.focus = self.rows[0] if delta > 0 else self.rows[-1]
            else:
                self.focus = self.rows[max(0, min(len(self.rows) - 1, at + delta))]
            self._show(self._screen)
        return self._screen

    def click(self, key: str) -> dict:
        """A click on a row: it takes the focus."""
        if key in self.rows:
            self.focus = key
            self._show(self._screen)
        return self._screen
