"""The screen model: the panel's screens as plain data, for every renderer but the panel.

A `Session` is one window's view of a project's state folder: the web dashboard keeps one per
browser tab, the terminal UI one per terminal. It returns the current screen, takes key presses,
clicks, the filter's text and locations, and refreshes. Enter (or a click) opens the focused ticket
or agent, Esc undoes one layer at a time, and what is open is read again on every refresh while it
shows. An action's key asks first and runs on its second press; the actions, and with them the keys
on offer and the help, come from one table (`ACTIONS`). It draws nothing, and it never reads files
or runs processes itself: runs come from its reader (`RunReader`, over `runmodel`), the time from
its clock, and actions go through its command runner. Tests replace any of the three.

A screen is JSON-able data:

    screen  = {shape, title, header: [line], sections: [section], aside: [section],
               focus: key | None, notice, noticeTone, keys: [key], pending: action id | None,
               filter, filtering, help: {title, rows: [key]} | None, live, location, trail: [location]}
    key     = {key, label, press}
    line    = [cell]
    cell    = {text, tone?, bold?, drop?}
    section = {key, title, rows: [row]}
    row     = {key, cells: [cell], bar?: {done, total, tone?, running?}, block?: {kind, text},
               children: [row], focusable, link: {href?, go?, copy?} | None, actions, current?}

`block` is long text each renderer shows its own way, by kind: plan, stat (a diff stat), diff,
handoff (Markdown), answer (JSON) and prompt. A `link` goes to `href` (http or https only), or to
another `go` location of the same session, and offers `copy`, a value to copy. `aside` is what sits
beside an opened item when there is room: the run's tickets. `location` names what is shown, so a
renderer can keep it in its address and come back to it (`Session.goto`); `trail` is the locations
back leads through, the shown one last.

A `key` is one the person can press here: how it is written, what it does, and `press`, the key a
click on it sends, so a click and a key press reach the same place. `notice` is the question of an
action waiting for its second press (tone warning), else the last action's result (ok, or error),
else a note that the run can't be read right now. `filtering` says the filter field is open.

Tones are a fixed set: accent, ok, warning, error, dim. `drop` says what a narrow view leaves out
first: 1 cost, 2 tokens, 3 the context bar, 4 the model; a cell without it always shows. A cell
that can drop carries its own separator, so the cells left always read as one line.

The wording is the panel's (`panel/hooks/views.tsx`), ported one for one: keep the two in step until
the panel renders these screens too. Standard library only.
"""

from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Callable
from urllib.parse import quote, unquote

sys.path.insert(0, str(Path(__file__).resolve().parent))
import runmodel  # noqa: E402
from runmodel import js_round, short  # noqa: E402

SHAPE = "screen-2"
RUNS_EVERY_MS = 3000  # how often a session looks for a newer run

# What a narrow view drops, first to last.
DROP_COST, DROP_TOKENS, DROP_CONTEXT, DROP_MODEL = 1, 2, 3, 4

LIVENESS_TONE = {"running": "accent", "quiet": "warning", "stopped": "error", "finished": "ok"}

EMPTY_TEXT = ("No supersprint run in this project yet. Start one with the sprint skill or "
              "`supersprint.py run --detach`; this page updates when one starts.")

DOWN = {"j", "ArrowDown", "Down", "Tab", "down"}
UP = {"k", "ArrowUp", "Up", "Shift+Tab", "BackTab", "up"}
OPEN = {"Enter", "enter"}
ESCAPE = {"Escape", "escape"}  # one layer at a time
BACK = {"h"}  # the panel's keys: esc h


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


def ticket_of(key: str | None) -> str | None:
    """The ticket a row key belongs to: `t:<id>` or `a:<id>:<label>`; None for any other row."""
    if key and key.startswith("t:"):
        return key[2:]
    if key and key.startswith("a:"):
        return key.split(":")[1]
    return None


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


def matches(t: dict, query: str) -> bool:
    """Whether the filter lets a ticket through: by id, ref or name, case ignored."""
    q = query.strip().lower()
    return not q or q in t["id"].lower() or q in t["ref"].lower() or q in t["name"].lower()


def tickets_section(s: dict, query: str) -> dict:
    shown = [t for t in s["tickets"] if matches(t, query)]
    rows = [ticket_row(t, s) for t in shown]
    if not query:
        return {"key": "tickets", "title": f"Tickets · {len(s['tickets'])}", "rows": rows}
    rows = rows or [row("none", [cell(f"No ticket matches “{query}”. Esc clears the filter.", "dim")])]
    return {"key": "tickets", "title": f"Tickets · {len(shown)} of {len(s['tickets'])} matching “{query}”", "rows": rows}


def run_screen(s: dict, query: str = "") -> dict:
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
        tickets_section(s, query),
    ]
    if s["log"]:
        sections.append({"key": "log", "title": "", "rows": [row(f"l:{i}", [cell(line, "dim")]) for i, line in enumerate(s["log"])]})
    return screen(f"run {s['runId']}", [header], sections, live=s["liveness"] in ("running", "quiet"))


def screen(title: str, header: list[list[dict]], sections: list[dict], live: bool = False) -> dict:
    return {"shape": SHAPE, "title": title, "header": header, "sections": sections, "focus": None, "notice": "",
            "noticeTone": None, "keys": [], "pending": None, "filter": "", "filtering": False, "help": None, "live": live}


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


# --- where a screen is: its location ----------------------------------------------------------------
#
# A location names what is open, so a renderer can keep it in its address: "" is the run screen of
# the newest run; "run/<id>" a run; "run/<id>/ticket/<ticket>" a ticket of it, and
# ".../agent/<label>" one of its agents. Each part is percent-encoded.

def item_location(run_id: str, item: dict) -> str:
    at = f"run/{quote(run_id, safe='')}/ticket/{quote(item['id'], safe='')}"
    return at + (f"/agent/{quote(item['label'], safe='')}" if item["kind"] == "agent" else "")


def parse_location(at: str, runs: list[str]) -> tuple[str | None, list[dict]] | None:
    """(run, stack) of a location; None when it names nothing: a malformed one, or a run that is not
    there. Names are only parsed here, never joined into a path."""
    raw = (at or "").strip().strip("/")
    if not raw:
        return None, []
    parts = [unquote(p) for p in raw.split("/")]
    if len(parts) not in (2, 4, 6) or parts[0] != "run" or parts[1] not in runs or not all(parts):
        return None
    if len(parts) == 2:
        return parts[1], []
    if parts[2] != "ticket":
        return None
    stack = [{"kind": "ticket", "id": parts[3]}]
    if len(parts) == 6:
        if parts[4] != "agent":
            return None
        stack.append({"kind": "agent", "id": parts[3], "label": parts[5]})
    return parts[1], stack


def screen_key(stack: list[dict]) -> str:
    """The screen shown, for the focus kept on each: 'run', 'ticket:<id>' or 'agent:<id>:<label>'."""
    if not stack:
        return "run"
    item = stack[-1]
    return f"ticket:{item['id']}" if item["kind"] == "ticket" else f"agent:{item['id']}:{item['label']}"


# --- an opened ticket or agent ----------------------------------------------------------------------

CALL_GLYPH = {"done": "✔", "running": "●", "failed": "✖"}
CALL_TONE = {"done": "ok", "running": "accent", "failed": "error"}
SEVERITY_TONE = {"blocker": "error", "major": "warning", "minor": "dim"}
SEVERITIES = ("blocker", "major", "minor")
FEED_GLYPH = {"tool": "⚙", "text": "›", "result": "✔"}
_REPO = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")


def block(key: str, kind: str, text: str) -> dict:
    """Long text a renderer shows its own way: plan, stat, diff, handoff (Markdown), answer, prompt."""
    r = row(key, [])
    r["block"] = {"kind": kind, "text": text}
    return r


def note(key: str, text: str) -> dict:
    return row(key, [cell(text, "dim")])


def web_url(url: str) -> str | None:
    """An address a page may link to: http(s) only."""
    return url if isinstance(url, str) and re.match(r"https?://[^\s]+\Z", url) else None


def section(key: str, title: str, rows: list[dict]) -> dict:
    return {"key": key, "title": title, "rows": rows}


def finding_row(key: str, f: dict) -> dict:
    tag = " · refuted" if f["refuted"] else " · confirmed" if f["verified"] else ""
    where = f"{f['file']}:{f['line']}" if f["file"] and f["line"] is not None else f["file"]
    dim = "dim" if f["refuted"] else None
    cells = [cell(f["severity"], SEVERITY_TONE.get(f["severity"], "dim"))]
    if f["lens"] or tag:
        cells.append(cell(f" ({f['lens']}{tag})" if f["lens"] else tag, "dim"))
    if where:
        cells.append(cell(f" {where}", dim))
    cells.append(cell(f" {f['issue']}", dim))
    return row(key, cells)


def review_section(r: dict) -> dict:
    live = [f for f in r["findings"] if not f["refuted"]]
    by = [(sev, sum(1 for f in live if f["severity"] == sev)) for sev in SEVERITIES]
    by = [(sev, n) for sev, n in by if n]
    number = f" {r['round'] + 1}" if r["round"] else ""
    counts = ", ".join(f"{n} {sev}" for sev, n in by) if by else "no findings"
    title = f"Review{number} · {counts}"
    order = sorted(r["findings"], key=lambda f: (f["refuted"], SEVERITIES.index(f["severity"]) if f["severity"] in SEVERITIES else -1))
    rows = [finding_row(f"f:{i}", f) for i, f in enumerate(order)]
    if r.get("fix"):
        rows.append(row("fix", [cell(f"→ {r['fix']['label'].replace('fix', 'fix ', 1)}: ", "accent"), cell(r["fix"]["summary"])]))
    return section(f"review-{r['round']}", title, rows)


def place_row(key: str, label: str, value: str, href: str | None = None, copy: bool = True) -> dict:
    """Where a ticket lives: a branch, worktree, commit or pull request, as a link and a value to copy."""
    r = row(key, [cell(f"{label} ", "dim"), cell(value)])
    link = {}
    if web_url(href or ""):
        link["href"] = href
    if copy:
        link["copy"] = value
    r["link"] = link
    return r


def ticket_screen(s: dict, t: dict, d: dict, repo: str | None) -> tuple[dict, list[str]]:
    """A ticket: its line and strip; its plan, agents (each opens), review rounds and fixes, change,
    where it lives, full diff and handoff note."""
    header = [ticket_row(t, s)["cells"]]
    if t["steps"]:
        header.append(strip(t, s))
    plan_rows = []
    if d["plan"]:
        if d["plan"]["summary"]:
            plan_rows.append(block("plan-text", "plan", d["plan"]["summary"]))
        files = d["plan"]["files"]
        if files:
            plan_rows.append(note("plan-files", f"{len(files)} file{'' if len(files) == 1 else 's'}: {', '.join(files)}"))
    sections = [section("plan", "Plan", plan_rows or [note("plan-none", "No plan yet.")])]

    agent_rows = []
    for a in d["agents"]:
        took = short((a["endMs"] if a["endMs"] is not None else s["nowMs"]) - a["startMs"])
        when = f"running {took}" if a["state"] == "running" else "failed" if a["state"] == "failed" else took
        agent_rows.append(row(agent_key(d["id"], a["label"]), [cell(f"{CALL_GLYPH[a['state']]} ", CALL_TONE[a["state"]]),
                                                             cell(a["label"]), cell(f" · {when}", "dim")], focusable=True))
    sections.append(section("agents", f"Agents · {len(d['agents'])}", agent_rows))
    sections += [review_section(r) for r in d["rounds"]]

    base = f"https://github.com/{repo}" if repo else None
    change = [block("stat", "stat", d["diffStat"])] if d["diffStat"] else [note("stat-none", "No change yet.")]
    if d["branch"]:
        change.append(place_row("branch", "branch", d["branch"], base and f"{base}/tree/{quote(d['branch'], safe='/')}"))
    if d["worktree"]:
        change.append(place_row("worktree", "worktree", d["worktree"]))  # a browser will not open a folder from a page
    if d["commit"]:
        change.append(place_row("commit", "commit", d["commit"], base and f"{base}/commit/{quote(d['commit'], safe='')}"))
    if web_url(d.get("pr", "")):
        change.append(place_row("pr", "pull request", d["pr"], d["pr"], copy=False))
    against = f" · against {d['base']}" if d["base"] else ""
    sections.append(section("change", f"Change{against}", change))
    sections.append(section("diff", "Diff", [block("diff-text", "diff", d["diff"])] if d.get("diff") else [note("diff-none", "No change yet.")]))
    sections.append(section("handoff", "Handoff note",
                            [block("handoff-text", "handoff", d["handoff"])] if d["handoff"] else [note("handoff-none", "Not handed off yet.")]))
    sc = screen(f"run {s['runId']} › {t['ref']} {t['name']}", header, sections)
    return sc, [r["key"] for r in agent_rows]


def agent_screen(s: dict, d: dict) -> dict:
    """One agent call: who, how long and what it cost; what it did (live); its answer; its prompt."""
    took = short((d["endMs"] if d["endMs"] is not None else s["nowMs"]) - d["startMs"])
    u = d["usage"] or {}
    if d["state"] == "running":
        state = f"running {took}"
    elif d["state"] == "failed":
        state = f"failed after {took}"
    else:
        state = f"done in {short(u['durationMs']) if u.get('durationMs') else took}"
    facts = [" ".join(x for x in (d.get("tool"), d.get("model")) if x), state,
             f"{tokens(u['tokens'])} tok" if u.get("tokens") else "",
             cost(u["costUsd"]) if u.get("costUsd") is not None else "",
             f"exit {u['exitCode']}" if u.get("exitCode") is not None else ""]
    header = [[cell(f"{CALL_GLYPH[d['state']]} ", CALL_TONE[d["state"]]), cell(f"{d['ref']} {d['label']}", bold=True),
               cell(f" · {' · '.join(f for f in facts if f)}", "dim")]]
    if d.get("reason"):
        header.append([cell(f"failed: {d['reason']}", "error")])
    feed_rows = [row(f"feed:{i}", [cell(f"{FEED_GLYPH[x['kind']]} ", "ok" if x["kind"] == "result" else "accent"),
                                   cell(x["text"], "dim" if x["kind"] == "text" else None)])
                 for i, x in enumerate(d["feed"])]
    if not feed_rows:
        feed_rows = [note("feed-none", "Nothing streamed yet." if d.get("tool") else "This tool streams nothing the panel can read.")]
    shown = len(d["prompt"].split("\n"))
    lines = f"first {shown} of {d['promptLines']} lines" if shown < d["promptLines"] else f"{d['promptLines']} lines"
    sections = [
        section("activity", f"Activity{' · live' if d['state'] == 'running' else ''}", feed_rows),
        section("answer", "Answer", [block("answer-text", "answer", d["answer"])] if d["answer"]
                else [note("answer-none", "Not answered yet." if d["state"] == "running" else "No answer.")]),
        section("prompt", f"Prompt · {lines}", [block("prompt-text", "prompt", d["prompt"])]),
    ]
    return screen(f"run {s['runId']} › {d['ref']} › {d['label']}", header, sections)


def aside(s: dict, current: str) -> list[dict]:
    """The run's tickets, beside an opened one when there is room: each links to its ticket."""
    rows = []
    for t in s["tickets"]:
        r = row(f"side:{t['id']}", [cell(f"{icon(t)} ", tone(t)), cell(t["ref"], bold=True), cell(f" {t['name']}")])
        r["link"] = {"go": item_location(s["runId"], {"kind": "ticket", "id": t["id"]})}
        if t["id"] == current:
            r["current"] = True
        rows.append(r)
    return [section("aside", f"Tickets · {len(rows)}", rows)]


# --- the reader: the run model, behind one seam ----------------------------------------------------

class RunReader:
    """A session's way to the project's runs: `runmodel` over `<state>/runs`, with one builder kept
    across refreshes so a rebuild reuses what did not change, and one detailer for what is open.
    `alive` and `git` are the run model's seams. A run whose run.json does not parse reads as None,
    so the session can say so, even when the builder still remembers its last good parse."""

    def __init__(self, state_dir: Path, alive: Callable[[object], bool] | None = None,
                 git: Callable[[list[str]], tuple[int, str]] | None = None):
        self.state_dir = Path(state_dir)
        self.runs_dir = self.state_dir / "runs"
        self.alive = alive
        self.builder = runmodel.Builder(git)
        self.detailer = runmodel.Detailer(builder=self.builder)
        self._checked: dict[str, tuple[tuple[int, int], bool]] = {}
        self._repo: tuple[tuple[int, int], str | None] | None = None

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

    def detail(self, run_id: str, snap: dict, ticket: str, label: str | None, now_ms: int) -> dict | None:
        """The opened ticket or agent of the run (runmodel.Detailer), read again only when it changed."""
        return self.detailer.detail(self.runs_dir / run_id, snap, ticket, label, now_ms)

    def repo(self) -> str | None:
        """The project's GitHub repository (`owner/name` in config.json), for links; None without one."""
        path = self.state_dir / "config.json"
        try:
            st = path.stat()
        except OSError:
            return None
        sig = (st.st_mtime_ns, st.st_size)
        if self._repo is None or self._repo[0] != sig:
            try:
                value = json.loads(path.read_text(encoding="utf-8")).get("repo")
            except (OSError, ValueError, UnicodeDecodeError, AttributeError, RecursionError):
                value = None
            self._repo = (sig, value if isinstance(value, str) and _REPO.fullmatch(value) else None)
        return self._repo[1]


# --- acting: the action table ---------------------------------------------------------------------
#
# The panel's table (`panel/hooks/actions.ts`), ported one for one for the run and its opened items;
# the Board and Ship come with their screens. The keys on offer and the help are built from it, so a
# key, its label and what it runs cannot drift apart. Each action is a CLI call, through the session's
# command runner: nothing here writes a run file.

LIVE = {"running", "quiet"}
SETTLED = {"ready", "deferred", "stopped", "planned", "needs-human"}
RUN_SCREENS = frozenset({"run", "ticket", "agent"})


@dataclass(frozen=True)
class Context:
    """What an action reads: the screen shown (run, ticket or agent), its run's snapshot, and the
    ticket an action on a ticket is for: the open one, else the focused row's."""
    screen: str
    snap: dict
    target: dict | None


@dataclass(frozen=True)
class Action:
    id: str
    key: str
    screens: frozenset[str]  # where it is offered
    on_ticket: bool  # it needs a target ticket
    when: Callable[[Context], bool]
    label: Callable[[Context], str]
    confirm: Callable[[Context], str] | None  # None: it changes nothing, so it runs on the first press
    argv: Callable[[Context], list[str]]
    done: Callable[[Context, str], str]  # the notice after it ran, from its output

    def applies(self, c: Context) -> bool:
        return c.screen in self.screens and (c.target is not None or not self.on_ticket) and self.when(c)


def _run(c: Context) -> str:
    return c.snap["runId"]


def _ref(c: Context) -> str:
    return c.target["ref"] if c.target else "the ticket"


def _handoff_failed(t: dict) -> bool:
    return bool(re.search("handoff", t["why"], re.I) and re.search("fail", t["why"], re.I))


ACTIONS: tuple[Action, ...] = (
    Action("stop-run", "x", RUN_SCREENS, False,
           when=lambda c: c.snap["liveness"] in LIVE,
           label=lambda c: "stop the run",
           confirm=lambda c: "press x again to stop the run",
           argv=lambda c: ["stop", _run(c)],
           done=lambda c, out: "Stopping the run"),
    Action("stop-ticket", "s", RUN_SCREENS, True,
           when=lambda c: c.snap["liveness"] in LIVE and c.target["status"] not in SETTLED,
           label=lambda c: f"stop {_ref(c)}",
           confirm=lambda c: f"press s again to stop {_ref(c)}",
           argv=lambda c: ["stop", _run(c), "--ticket", c.target["id"]],
           done=lambda c, out: f"Stopping {_ref(c)}"),
    Action("resume", "r", RUN_SCREENS, False,
           when=lambda c: c.snap["liveness"] == "stopped",
           label=lambda c: "resume",
           confirm=lambda c: f"press r again to resume {_run(c)}",
           argv=lambda c: ["run", "--resume", _run(c), "--detach"],
           done=lambda c, out: f"Resuming {_run(c)}"),
    Action("build", "g", RUN_SCREENS, False,
           when=lambda c: c.snap["planOnly"] and c.snap["liveness"] == "finished",
           label=lambda c: "build the plans",
           confirm=lambda c: "press g again to build the planned run",
           argv=lambda c: ["run", "--resume", _run(c), "--build", "--detach"],
           done=lambda c, out: "Building the planned run"),
    Action("retry-handoff", "t", RUN_SCREENS, True,
           when=lambda c: _handoff_failed(c.target) and c.snap["liveness"] in ("stopped", "finished"),
           label=lambda c: f"retry handoff {_ref(c)}",
           confirm=lambda c: f"press t again to retry the handoff of {_ref(c)}",
           argv=lambda c: ["run", "--resume", _run(c), "--detach"],
           done=lambda c, out: f"Retrying the handoff of {_ref(c)}"),
    Action("mark-ready", "m", RUN_SCREENS, True,
           when=lambda c: c.target["status"] == "needs-human",
           label=lambda c: f"mark {_ref(c)} ready",
           confirm=lambda c: f"press m again to mark {_ref(c)} ready",
           argv=lambda c: ["mark", c.target["id"], "ready"],
           done=lambda c, out: out.strip() or "Marked ready"),
)


Runner = Callable[[list[str]], tuple[int, str, str]]  # argv for supersprint.py -> (exit code, stdout, stderr)


def key_entry(key: str, label: str, press: str) -> dict:
    """A key on offer: how it is written, what it does, and the key a click on it presses."""
    return {"key": key, "label": label, "press": press}


# --- the session ---------------------------------------------------------------------------------

class Session:
    """One window's view: the run it follows, what is open (a stack: a ticket, then one of its
    agents), the focus on each screen, the filter, the help overlay, and an action waiting for its
    second press."""

    def __init__(self, state_dir: Path, clock: Callable[[], int] = runmodel.clock,
                 run_command: Runner | None = None, reader: RunReader | None = None):
        self.state_dir = Path(state_dir)
        self.clock = clock
        self.run_command = run_command
        self.reader = reader or RunReader(self.state_dir)
        self.run_id: str | None = None  # the newest run
        self.picked_at: int | None = None
        self.last_good: dict[str, dict] = {}  # by run: its last snapshot that could be read
        self.view_run: str | None = None  # a run asked for by its location, instead of the newest
        self.stack: list[dict] = []  # what is open, the last shown
        self.stack_run: str | None = None  # the run what is open belongs to
        self.focus_by: dict[str, str] = {}
        self.rows: list[str] = []
        self.snap: dict | None = None  # the shown run's snapshot, which the actions read
        self.filter = ""
        self.filtering = False  # the filter field is open
        self.help = False
        self.pending: tuple[str, str | None, str] | None = None  # (action, its target ticket, the question)
        self.said: tuple[str, str] = ("", "ok")  # the last action's result: (notice, tone)
        self.stale = ""  # the shown run can't be read; this is its last good view
        self._screen: dict = {}
        self._json = ""
        self.refresh()

    @property
    def focus(self) -> str | None:
        return self.focus_by.get(screen_key(self.stack))

    @focus.setter
    def focus(self, key: str | None) -> None:
        if key is None:
            self.focus_by.pop(screen_key(self.stack), None)
        else:
            self.focus_by[screen_key(self.stack)] = key

    def kind(self) -> str:
        """The screen shown: run, ticket or agent."""
        return self.stack[-1]["kind"] if self.stack else "run"

    def shown_run(self) -> str | None:
        return self.stack_run if self.stack else (self.view_run or self.run_id)

    def location(self) -> str:
        return self.trail()[-1]

    def trail(self) -> list[str]:
        """The locations from the bottom of the stack to what is shown: where back leads, in order. What
        is open in a run other than the newest leads back to that run, so a location alone says where
        back leads, and a reload goes back the same way."""
        run = (self.stack_run if self.stack_run != self.run_id else None) if self.stack else self.view_run
        root = f"run/{quote(run, safe='')}" if run else ""
        return [root, *(item_location(self.stack_run, item) for item in self.stack)]

    def screen(self) -> dict:
        return self._screen

    def refresh(self) -> bool:
        """Read again, through the reader, what changed; True when the screen changed."""
        now = self.clock()
        if self.picked_at is None or now - self.picked_at >= RUNS_EVERY_MS or self.run_id is None:
            self.picked_at = now
            runs = self.reader.runs()
            self.run_id = runs[-1] if runs else None
        shown = self.shown_run()
        self.last_good = {k: v for k, v in self.last_good.items() if k in (shown, self.run_id)}
        self.stale = ""
        snap = None
        rows: list[str] | None = None
        if shown is None:
            base = message_screen("supersprint", EMPTY_TEXT)
        else:
            snap = self.reader.snapshot(shown, now)
            if snap is not None:
                self.last_good[shown] = snap
            elif shown in self.last_good:
                snap = self.last_good[shown]
                self.stale = f"Run {shown} can't be read right now; this is the last good view."
            if snap is None:
                base = message_screen(f"run {shown}", f"Run {shown} can't be read: its run.json is damaged.")
            elif not self.stack:
                base = run_screen(snap, self.filter)
            else:
                base, rows = self._opened(snap, shown, now)
        self.snap = snap
        base["location"], base["trail"] = self.location(), self.trail()
        self.rows = rows if rows is not None else focusable([r for sec in base["sections"] for r in sec["rows"]])
        focus = self.focus
        if focus not in self.rows:
            fallback = ticket_key(ticket_of(focus)) if focus and focus.startswith("a:") else None
            self.focus = fallback if fallback in self.rows else None
        if self.pending and self._asked() is None:
            self.pending = None  # what it asked about changed: the second press must not run something else
        return self._show(base)

    def _opened(self, s: dict, run_id: str, now: int) -> tuple[dict, list[str]]:
        """The screen of what is open, with the run's tickets beside it."""
        item = self.stack[-1]
        t = next((x for x in s["tickets"] if x["id"] == item["id"]), None)
        rows: list[str] = []
        if t is None:
            sc = message_screen(f"run {s['runId']}", f"This ticket is not in run {s['runId']}.")
        else:
            d = self.reader.detail(run_id, s, item["id"], item.get("label"), now)
            if d is None:
                missing = f"{t['ref']} has no agent {item.get('label')} in this run." if item["kind"] == "agent" else f"{t['ref']} can't be read right now."
                sc = message_screen(f"run {s['runId']} › {t['ref']}", missing)
            elif item["kind"] == "ticket":
                sc, rows = ticket_screen(s, t, d, self.reader.repo())
            else:
                sc = agent_screen(s, d)
        sc["aside"] = aside(s, item["id"])
        sc["live"] = s["liveness"] in ("running", "quiet")
        return sc, rows

    # --- the actions -------------------------------------------------------------------------------

    def _context(self) -> Context | None:
        if self.snap is None:
            return None
        tid = self.stack[0]["id"] if self.stack else ticket_of(self.focus)
        target = next((t for t in self.snap["tickets"] if t["id"] == tid), None) if tid else None
        return Context(self.kind(), self.snap, target)

    def offered(self) -> list[Action]:
        """The actions that apply to what is shown and focused."""
        c = self._context()
        return [a for a in ACTIONS if c is not None and a.applies(c)]

    def _target_id(self) -> str | None:
        c = self._context()
        return c.target["id"] if c and c.target else None

    def _asked(self) -> Action | None:
        """The pending action, while it still applies to the same target."""
        if not self.pending:
            return None
        action = next((a for a in self.offered() if a.id == self.pending[0]), None)
        return action if action and self.pending[1] == self._target_id() else None

    def _act(self, action: Action) -> None:
        """The first press asks; the second runs it. A failed command says why."""
        c = self._context()
        target = self._target_id()
        if action.confirm and self._asked() is not action:
            self.pending = (action.id, target, action.confirm(c))
            self._show(self._screen)
            return
        self.pending = None
        if self.run_command is None:
            self.said = ("This view can't run commands.", "error")
        else:
            try:
                code, out, err = self.run_command(action.argv(c))
            except Exception as e:  # noqa: BLE001 - whatever went wrong is the notice
                code, out, err = 1, "", str(e)
            self.said = (action.done(c, out), "ok") if code == 0 else ((err or out).strip() or "the command failed", "error")
        self.picked_at = None  # a resumed or rebuilt run may be a new one
        self.refresh()

    # --- keys on offer, and the screen -------------------------------------------------------------

    def _keys(self) -> list[dict]:
        """The keys that work here, as the panel's `keysFor` lists them: the key bar and the help."""
        kind = self.kind()
        keys: list[dict] = []
        if self.snap is None and not self.stack:
            return keys  # no run yet, or one that can't be read: nothing to do here
        if self.rows or (kind == "run" and self.filter):
            keys += [key_entry("j ↓", "next", "j"), key_entry("k ↑", "previous", "k"),
                     key_entry("enter", "open ticket or agent" if kind == "run" else "open agent", "Enter")]
        if kind != "run":
            keys.append(key_entry("esc h", "back", "Escape"))
        if kind == "run" and self.snap is not None:
            keys.append(key_entry("/", f"filter: {self.filter}" if self.filter else "filter tickets", "/"))
        c = self._context()
        keys += [key_entry(a.key, a.label(c), a.key) for a in self.offered()]
        keys.append(key_entry("?", "hide keys" if self.help else "keys", "?"))
        if kind == "run" and (self.filter or self.view_run):
            keys.append(key_entry("esc", "clear filter" if self.filter else "back to the newest run", "Escape"))
        return keys

    def _show(self, base: dict) -> bool:
        base["focus"] = self.focus
        keys = self._keys()
        base["keys"] = keys
        base["help"] = {"title": f"Keys · {self.kind()}", "rows": keys} if self.help else None
        base["pending"] = self.pending[0] if self.pending else None
        if self.pending:
            base["notice"], base["noticeTone"] = self.pending[2], "warning"
        elif self.said[0]:
            base["notice"], base["noticeTone"] = self.said
        else:
            base["notice"], base["noticeTone"] = self.stale, ("warning" if self.stale else None)
        base["filter"], base["filtering"] = self.filter, self.filtering
        base.setdefault("aside", [])
        text = json.dumps(base, sort_keys=True, ensure_ascii=False)
        changed = text != self._json
        self._screen, self._json = base, text
        return changed

    # --- input -------------------------------------------------------------------------------------

    def press(self, key: str) -> dict:
        """A key, as the browser names it (`j`, `ArrowDown`, `Shift+Tab`, `Enter`, `Escape`, `x`); the
        screen after it. An action's key asks, then runs it; any other key drops the question."""
        if self.filtering:  # its letters are the person's text, which comes through set_filter
            if key in OPEN or key in ESCAPE:
                self.filtering = False
                self._show(self._screen)
            return self._screen
        action = next((a for a in self.offered() if a.key == key), None)
        if action:
            self._act(action)
            return self._screen
        asked, self.pending = self.pending, None
        delta = 1 if key in DOWN else -1 if key in UP else 0
        if delta and self.rows:
            focus = self.focus
            at = self.rows.index(focus) if focus in self.rows else -1
            if at < 0:
                self.focus = self.rows[0] if delta > 0 else self.rows[-1]
            else:
                self.focus = self.rows[max(0, min(len(self.rows) - 1, at + delta))]
        elif key in OPEN:
            self._open(self.focus)
        elif key in ESCAPE:
            if asked:
                self.said = ("", "ok")
            else:
                self._escape()
        elif key in BACK:
            self._back()
        elif key == "?":
            self.help = not self.help
        elif key == "/" and self.kind() == "run" and self.snap is not None:
            self.filtering, self.help = True, False
        self._show(self._screen)
        return self._screen

    def _escape(self) -> None:
        """Escape, one layer at a time, as in the panel: the question (in `press`), the help, the
        screen, the filter, then back from a past run. It also clears the last action's notice."""
        self.said = ("", "ok")
        if self.help:
            self.help = False
        elif self.stack:
            self._back()
        elif self.filter:
            self.set_filter("", done=True)
        elif self.view_run:
            self._back()

    def set_filter(self, text: str, done: bool) -> dict:
        """The filter's text as it is typed (`done`: the field closes); it applies to the run screen."""
        self.filter, self.filtering = text.strip(), not done and self.kind() == "run"
        self.pending = None
        self.refresh()
        return self._screen

    def click(self, key: str) -> dict:
        """A click on a row: it takes the focus and opens, as Enter would."""
        if key in self.rows:
            self.pending = None
            self.focus = key
            self._open(key)
        return self._screen

    def goto(self, at: str) -> dict:
        """Show the place a location names (the address bar, the browser's back and forward); the run
        screen when it names nothing. The row each item is opened from keeps the focus below it."""
        got = parse_location(at, self.reader.runs())
        run, stack = got if got is not None else (None, [])
        self.pending = None
        if at != self.location():
            self._moved()
        if stack:
            self.stack_run, self.view_run = run, None
            for i, item in enumerate(stack):
                below = screen_key(stack[:i])
                self.focus_by[below] = ticket_key(item["id"]) if item["kind"] == "ticket" else agent_key(item["id"], item["label"])
        else:
            self.view_run = run
        self.stack = stack
        self.refresh()
        return self._screen

    def _open(self, key: str | None) -> None:
        if not key:
            self._show(self._screen)
            return
        if key.startswith("t:"):
            items = [{"kind": "ticket", "id": key[2:]}]
        elif (m := re.fullmatch(r"a:([^:]+):(.+)", key)):
            items = [{"kind": "agent", "id": m.group(1), "label": m.group(2)}]
            if not self.stack:
                # An agent opened from the run screen sits on its ticket, as its location says: back
                # leads through the ticket, with the agent focused there.
                items.insert(0, {"kind": "ticket", "id": m.group(1)})
                self.focus_by[screen_key(items[:1])] = key
        else:
            self._show(self._screen)
            return
        if not self.stack:
            self.stack_run = self.shown_run()
        self.stack = [*self.stack, *items]
        self._moved()
        self.refresh()

    def _back(self) -> None:
        if self.stack:
            self.stack = self.stack[:-1]
            if not self.stack:
                self.view_run = self.stack_run if self.stack_run != self.run_id else None
        elif self.view_run:
            self.view_run = None
        else:
            return
        self._moved()
        self.refresh()

    def _moved(self) -> None:
        """Another screen shows: the last result, the help and the filter field belong to the one left."""
        self.said, self.help, self.filtering = ("", "ok"), False, False
