# Spec: the supersprint panel as the control room of the software factory

Status: ready for implementation, one slice at a time (see **Slices** at the end).
Builds on the one-engine refactor (every sprint runs on the Python runner).

## Problem Statement

Since the refactor, every sprint runs on the Python runner. The only live view of a run is the supersprint
panel, and today it is not good enough to replace Claude Code's native Workflow view, which the user
preferred:

- It refreshes every 5 seconds from a status file that changes only when a stage starts or ends, so the
  phases look frozen for minutes and then jump.
- It cannot say what an agent is doing right now. The runner writes an agent's log only after the agent
  exits, so a 10-minute implement step is a silent "implement".
- It reports a run as "stopped?" after 15 minutes without a status write, even when one long agent call is
  working normally. The user cannot trust it.
- It shows no progress visual, no model, tokens, cost or context use per agent, and no per-ticket
  pipeline (which reviewers ran, how many fix rounds).
- There is no way to look inside a ticket or an agent: the plan, the findings, the handoff note, the
  diff, the prompt, the answer. The user has to dig through the run folder.
- There is no way to act from it: stop a run, resume it, continue a `--plan` run into the build, mark a
  hand-fixed ticket ready, hand ready tickets to ship. All of that means typing CLI commands or asking
  Claude.
- It is not usable by keyboard beyond scrolling.
- It shows one run only. The plugin is meant to become a software factory (board → plan → tickets →
  runs → ship), and the panel has no view of anything before or after a run.

## Solution

Rebuild the panel into a keyboard-driven control room with four screens, plus a compact band above the
prompt:

1. **Run** (the default): a live view of the newest (or chosen) run. Each phase has a progress bar and
   updates within about a second of the runner's change. Each ticket has a pipeline strip
   (Plan → Build → Review → Handoff, with one dot per reviewer/verifier and a marker per fix round). The
   agents running under each ticket show tool, model, elapsed time, current activity (latest tool call or
   file), context-window fill, tokens and cost. Totals and an estimate of time left sit in the header.
   Staleness is honest: "stopped" only when the runner process is gone, "quiet for N min" when it is
   alive but silent.
2. **Drill-down**: Enter on a ticket opens its plan, findings by severity, fix rounds, handoff note and
   diff stat. Enter on an agent opens its prompt, a live activity feed, its final answer and its usage.
   Esc goes back.
3. **Board**: the tracker's tickets by column (Ready, Blocked, In a run, Needs you, Ready to ship), with
   blockers named. Select tickets and start a sprint from here.
4. **Runs**: the run history with outcome, duration, cost and counts. Open any past run in the Run
   screen.
5. **Ship**: ready tickets with commit message, risk and stack order, handed to Claude to ship.

Every element is reachable by keyboard: Tab/Shift+Tab or j/k to move, Enter to open, Esc to go back,
1–4 to switch screens, a letter hotkey for each action, `/` to filter, `?` for a help overlay. Actions
that change things (stop, mark ready) ask for confirmation first.

The runner gains what the panel needs to read: agent output streamed to the agent's log while it runs,
usage per finished agent, a liveness signal, and a stop command.

## User Stories

### Watching a run live

1. As a developer running a sprint, I want the phase counts to change within about a second of an agent
   starting or finishing, so that the panel feels live like the native Workflow view.
2. As a developer, I want a progress bar for each phase (Plan, Build, Review, Handoff), so that I can
   see at a glance how far the run is.
3. As a developer, I want an overall progress bar for the run, so that I know roughly how much is left.
4. As a developer, I want each ticket to show a pipeline strip (Plan → Build → Review → Handoff), so
   that I can see where each ticket is without reading stage labels.
5. As a developer, I want the Review step to show one marker per reviewer lens and per verifier, filled
   when done, so that I can see how many reviewers are still working.
6. As a developer, I want each fix round shown on the strip, so that I can see a ticket bouncing between
   review and fix.
7. As a developer, I want every agent running for a ticket listed under it, so that I see the parallel
   work the way the native view shows subagents.
8. As a developer, I want each agent row to show its tool (claude, codex, cursor) and model, so that I
   know who is doing the work.
9. As a developer, I want each agent row to show how long it has been running, so that I can spot one
   that runs unusually long.
10. As a developer, I want each running agent to show its latest action (the tool it called and the file
    or command), so that I know what it is doing right now.
11. As a developer, I want each running agent to show how full its context window is, as a small bar and
    a percent, so that I can see when an agent is close to its limit.
12. As a developer, I want each agent to show tokens used and cost, so that I know what the run costs
    while it runs.
13. As a developer, I want finished agents to collapse into one line with their result (for example
    "2 findings, 1 minor" or "plan: 4 files"), so that the list stays short.
14. As a developer, I want the run header to show elapsed time, tools in use, total tokens and total
    cost, so that I have the run's vital signs in one line.
15. As a developer, I want an estimate of the time left, based on how long the same stages took in
    earlier runs, so that I can decide whether to wait.
16. As a developer, I want the size of each ticket's change so far (files, insertions, deletions, new
    files), so that I can see how big the work is getting.
17. As a developer, I want high-risk tickets marked, so that I know which ones need a careful look.
18. As a developer, I want deferred and waiting tickets to say why (overlaps #824 on runs.ts, waits for
    #823), so that I understand the order.
19. As a developer, I want the last few log lines under the tickets, so that I see the runner's own
    narration.

### Trusting the state

20. As a developer, I want the panel to say "stopped" only when the runner process is no longer alive,
    so that I am not told a healthy run stopped.
21. As a developer, I want "quiet for N min" in a warning colour when the runner is alive but nothing has
    been written for a long time, so that I can investigate a hung agent.
22. As a developer, I want a stopped run to show how to resume it, so that I can continue in one step.
23. As a developer, I want a finished run to show the finish time and the outcome (ready, needs you,
    deferred counts), so that I can read the result at a glance.
24. As a developer, I want an agent that failed (crash, timeout, bad output) marked as failed with its
    reason, so that failures are not hidden in a log.
25. As a developer, I want a handoff that failed twice to say so and offer the retry, so that I can
    recover without reading the CLI docs.

### Drilling down

26. As a developer, I want to press Enter on a ticket to open its detail view, so that I can see
    everything about one ticket without leaving the panel.
27. As a developer, I want the ticket view to show the plan summary and the files it plans to touch, so
    that I can check the approach.
28. As a developer, I want the ticket view to list review findings grouped by severity, with refuted ones
    marked, so that I know what the reviewers found.
29. As a developer, I want each fix round shown with what triggered it and what changed, so that I can
    follow the review loop.
30. As a developer, I want the handoff note rendered as Markdown in the ticket view, so that I read it
    in place.
31. As a developer, I want the ticket's diff stat and a key to open the full diff, so that I can look at
    the code.
32. As a developer, I want the ticket's branch, worktree path and commit shown, with a key to copy each,
    so that I can jump to it in my editor or terminal.
33. As a developer, I want to press Enter on an agent to open its detail view, so that I can inspect a
    single agent.
34. As a developer, I want the agent view to show the prompt it was given, so that I can see what it was
    told.
35. As a developer, I want the agent view to show a live, scrolling feed of its tool calls and messages,
    so that I can watch it work the way the native view lets me open a subagent.
36. As a developer, I want the agent view to show its final structured answer, so that I see what it
    reported.
37. As a developer, I want the agent view to show model, tokens in/out, cost, duration and exit status,
    so that I can judge its efficiency.
38. As a developer, I want Esc to go back one level and keep my place in the list, so that navigating
    never loses context.
39. As a developer, I want the view to keep my selection when the data refreshes, so that the focus does
    not jump while I read.

### Acting on a run

40. As a developer, I want a key to stop the whole run, with a confirmation, so that I can halt a run
    that is going wrong.
41. As a developer, I want a key to stop one ticket's chain, with a confirmation, so that I can drop one
    ticket without losing the others.
42. As a developer, I want a key to resume a stopped run, so that I can continue after a crash or a
    reboot.
43. As a developer, I want a key to continue a `--plan` run into the build after I have read the plans,
    so that the plan-first flow takes one key.
44. As a developer, I want a key to retry only a failed handoff, so that I recover a ticket cheaply.
45. As a developer, I want a key to mark a ticket I fixed by hand as ready, so that ship picks it up.
46. As a developer, I want a key to hand the ready tickets to Claude to ship, so that I go from review to
    PR without typing.
47. As a developer, I want a key to show findings that repeat across tickets with a "fix it at the
    source" hint, so that the factory improves over time.
48. As a developer, I want every action that changes state to ask for confirmation and say what it will
    do, so that a stray key cannot break a run.
49. As a developer, I want the result of an action (started, stopped, failed with reason) shown in the
    panel, so that I know it worked.

### Keyboard

50. As a keyboard user, I want to reach every element and action without a mouse, so that I never leave
    the keyboard.
51. As a keyboard user, I want Tab/Shift+Tab and j/k to move between rows, so that navigation feels
    familiar.
52. As a keyboard user, I want 1–4 to switch between Board, Runs, Run and Ship, so that screens are one
    key away.
53. As a keyboard user, I want `/` to filter tickets by id or name, so that I can find one in a large
    run.
54. As a keyboard user, I want `?` to show every key available on the current screen, so that I do not
    have to memorise them.
55. As a keyboard user, I want the opening command to focus the pane, so that I can start using keys at
    once.
56. As a keyboard user, I want each action's hotkey shown next to it, so that I learn the keys by using
    the panel.
57. As a keyboard user, I want the focused row clearly highlighted, so that I always know where I am.

### Board, runs and ship (factory screens)

58. As a developer, I want a Board screen with tickets by column (Ready, Blocked, In a run, Needs you,
    Ready to ship), so that I see the whole factory state.
59. As a developer, I want each blocked ticket to name what it waits on, so that I can unblock it.
60. As a developer, I want to select several tickets on the Board and start a sprint on them, so that
    starting work is one action.
61. As a developer, I want to choose plan-only when starting from the Board, so that I can review plans
    first.
62. As a developer, I want a Runs screen with past runs, their outcome, duration, cost and ticket counts,
    so that I can compare runs.
63. As a developer, I want to open a past run in the Run screen, so that I can review what happened.
64. As a developer, I want a Ship screen listing ready tickets with commit message, risk and stack order,
    so that I can decide what to ship.
65. As a developer, I want the Ship screen to show PR status for shipped tickets, so that I can follow
    them to merge.
66. As a product owner (future), I want tickets that agents planned and wrote to appear on the Board for
    my approval, so that planning becomes part of the factory.

### The band above the prompt

67. As a developer with the pane closed, I want a one-line band with a progress bar, the busiest ticket's
    stage, the number needing me and elapsed time, so that I can follow the run without opening the pane.
68. As a developer, I want the band to turn to a warning colour when a ticket needs me, so that I notice.
69. As a developer, I want one notification when a ticket needs me or the run finishes, so that I can
    work on something else meanwhile.
70. As a developer, I want the band to disappear when there is no recent run, so that it does not take
    space for nothing.

### Other tools and environments

71. As a Codex or Cursor user, I want agents run with those tools to show at least elapsed time and their
    final usage, even if the tool streams less detail, so that mixed runs still read well.
72. As a developer on a narrow terminal, I want the panel to drop columns (cost, context bar) before it
    truncates names, so that it stays readable.
73. As a developer, I want the panel to stay responsive with ten tickets and thirty agents, so that it
    scales to a real sprint.

## Implementation Decisions

### Overall shape

- The panel stays a read-mostly view over the run folder: the runner remains the only writer of run
  state. The panel acts only by running the supersprint CLI (stop, resume, build, mark, run) or by
  sending a prompt to Claude (ship). It never edits run files.
- The panel is split into deep modules behind small interfaces, so that each is tested alone:
  - **Run reader**: given a state folder and a run id (or "newest"), returns the run's snapshot
    (tickets, phases, agents, usage, liveness, and its wording). It builds none of it: it reads the
    run model's `snapshot.json`, which the runner keeps in the run folder (`scripts/runmodel.py`), and
    asks `supersprint.py snapshot <run>` when there is no file, the file has a shape the panel does not
    know, or the runner is gone. A shape the panel does not know is declined, never misread: the last
    good snapshot stays. For the drill-down it asks `supersprint.py detail <run> <ticket> [agent]` when
    a ticket or agent opens and while it shows (again when the run writes something, and for an open
    ticket of a live run every 10 s, for its diff), and for the Board, Runs and Ship screens it asks
    `supersprint.py factory` on a slow cadence. It reads no other file of a run; the only other look
    at the runs folder is which run is newest (the run.json written last). All reads and commands go
    through the mod engine interface.
  - **Activity parser**: given an agent's streamed log and its tool, returns what the agent did and
    said, for the agent drill-down and the run screen's agent rows. It is part of the run model
    (`scripts/runmodel.py`): one parser per tool; unknown formats yield nothing rather than failing.
  - **Views**: Run, Ticket, Agent, Board, Runs, Ship and Help. Each takes the snapshot and the UI
    state and returns a tree. No reads inside views.
  - **Navigation state**: the current screen, the stack of opened items, the focused row per screen, the
    filter, and a pending confirmation. Kept in session state so a reload keeps the user's place.
  - **Actions**: a table of action id → label, hotkey, which screens and items it applies to, whether it
    needs confirmation, and the CLI call or prompt it runs. Views and the help overlay both read the
    table, so keys and help never drift apart.
- The snapshot shape is versioned: `runmodel.SHAPE`, which the panel's reader names too
  (`run-snapshot-1`). A change to the snapshot's keys or their meaning bumps both; a test fails when
  they differ. The panel's session-state tags (the existing `shape` mechanism) change with it.
- The views use the snapshot's own words (`livenessLabel`, `countsText`, `quietMinutes`, each step's
  result and reason) rather than building them, so the panel, the CLI and every other view say the same.

### Refresh

- The panel refreshes about once a second while a run is live, and every few seconds otherwise. Each
  refresh costs one stat of `snapshot.json`, and one read when its size or modification time changed.
  Between the runner's writes (at least every 10 seconds while the run is live) the panel moves only
  the snapshot's clock, so elapsed times keep counting every second.
- A live snapshot nobody has written for longer than the stale threshold reads as stopped when the
  runner's process is gone, by the same rule as `status` (a run just started is never stopped). Then
  the panel asks `supersprint.py snapshot`, once per change of the file, and shows its answer; if the
  CLI fails, it shows the file as stopped. A run without a usable file is asked about at most every
  five seconds.
- The band and the pane share one snapshot.

### Run folder contract (runner → panel)

These are the additions the runner makes. Existing files keep their meaning.

- **Streamed agent log**: the agent's log file is written while the agent runs, line by line, not after
  it exits. For claude, the adapter switches to the streaming JSON output format and the final result is
  taken from the stream's result event. Codex and Cursor stream whatever event output their CLIs give;
  where a tool offers no stream, the log is still appended as output arrives.
- **Usage on the result**: each finished agent's result file records the tool, model, duration, tokens
  in/out (and cache tokens where reported), cost where reported, and exit status. Fields a tool does not
  report are absent, never guessed.
- **Context window**: the context fill is computed from the latest usage event in the stream against the
  model's window size. The window size comes from the stream when reported, else from a small table of
  known models; unknown models show no context bar.
- **Liveness**: the run's status records the runner's process id (already present) and the runner
  touches a heartbeat at a fixed short interval while alive. The panel's states become:
  - `running`: heartbeat recent;
  - `quiet`: process alive, heartbeat recent, but no status or log change for a long time;
  - `stopped`: heartbeat old and process not alive;
  - `finished`: the run has a finish time.
  The 15-minute "stalled" guess based on the status file is removed.
- **Stop**: a new CLI command stops a run, or one ticket's chain, by signalling the runner. The runner
  ends the affected agent processes, marks the tickets as stopped with a reason, and leaves the run
  resumable. Resume, build-after-plan, handoff-only retry and mark-ready already exist and are reused.
- **Agent labels** stay as they are (plan, implement, review-<lens>, verify…, fix<N>, handoff,
  handoff2, resolve<k>). The panel derives the pipeline strip from them.

### Estimates

- Time left is estimated from the median duration of each stage label across recent finished runs in
  the same state folder, applied to the stages each live ticket still has to pass. With no history, no
  estimate is shown.

### Keyboard model

- The pane takes the keyboard when opened by the command or the focus chord. Rows are Buttons with stable
  keys (ticket id, agent label), so the focus survives redraws. j/k and arrow keys are handled by a key
  hook on the pane and move the focus; Enter opens; Esc pops the navigation stack.
- Global keys: 1–4 screens, `/` filter, `?` help, Esc back. Action keys are single letters from the
  action table, shown next to each action and in help; they apply to the focused item.
- Confirmation is a two-step press inside the panel (the action shows "press s again to stop #824" or
  a confirm/cancel pair). No browser-style dialogs.

### Layout

- Widths: the pane drops columns in a fixed order as it narrows: cost, then tokens, then context bar,
  then model. Names truncate last.
- The band is one line with the pane closed (progress bar, busiest ticket, needs-you count, elapsed),
  and keeps the current ticket-per-line form only when given more rows.
- Colours: running in the accent colour, needs you / quiet in warning, failed in error, done dim.

### Factory screens

- The Board reads the tickets through the existing CLI (tickets with status and reason) on a slow
  cadence, not on every refresh, and caches the result.
- Starting a sprint from the Board runs the same detached run command the sprint skill uses.
- Ship hands the selected ready tickets to Claude by running the ship skill's slash command
  ("/supersprint:ship #825 #827"), since that skill runs only when asked for by name; its approval step
  stays with the user and Claude.

## Testing Decisions

- A good test drives the panel the way a person does and checks what they see: mount the pane or band
  with a fake project (the run model's golden snapshot files, and for the drill-down and the factory
  screens the golden output of `supersprint.py detail` and `supersprint.py factory` as fake process
  results), press keys, and assert on the drawn text. Tests do not reach into internal state or helper functions.
- **Seam 1, the panel (existing, highest)**: the mod test harness that mounts the pane and band against
  mocked filesystem, process and clock calls, as the current panel tests do. Every panel story is tested
  here: live phase changes (advance the fake clock and change a file, expect the new count), liveness
  states, agent rows from the snapshot, drill-down and back by keys, focus kept across a
  refresh, actions running the right CLI command after confirmation, help listing the action table.
  Recorded stream logs from real claude, codex and cursor runs are kept as fixtures.
- **Seam 2, the runner (existing)**: the runner's loop with a fake adapter, as the current runner tests
  do. Covers heartbeat writing, usage saved on results, stop of a run and of one ticket (agents ended,
  tickets marked stopped, run resumable), and resume after stop.
- **Seam 3, the adapters (existing)**: adapter tests with a replaced process call, as the current
  adapter tests do. Covers parsing the claude stream's result event into the same structured answer as
  before, usage extraction per tool, and the log being written while output arrives.
- No new seams are introduced. Reading a run folder (phases, agent activity from stream logs, usage,
  liveness, the detail of a ticket or agent, the factory) is tested in the run model's tests against
  golden files (`tests/test_runmodel.py`, `tests/test_detail.py`, `tests/test_factory.py`); the
  panel's tests are fed those same goldens through `panel/hooks/goldens.test-data.ts`, written with
  them by `UPDATE_GOLDEN=1 python3 -m unittest tests.test_detail tests.test_factory
  tests.test_runmodel` (the run model last).
- One manual smoke per slice in a scratch repo with a real run, watching the pane live, before the slice
  is called done.

## Out of Scope

- Agents planning and writing tickets (the factory's planning step). The Board only leaves room for it.
- Ingest and the project knowledge.
- Pausing an agent mid-call (stop and resume cover the need).
- Editing tickets or plans from the panel.
- A desktop- or mobile-specific layout beyond what the shared elements give for free.
- Any change to how tickets are built, reviewed or shipped.
- Merging PRs from the panel.

## Further Notes

- This work stacks on the one-engine refactor branch. Because the plugin installs from main, the
  refactor and at least slices 1–3 should be released together (0.11.0) so that no install gets the
  runner without a usable panel.
- The claude adapter's switch to streaming output is the riskiest runner change: the final answer must
  parse exactly as before. Keep the recorded-output adapter test and add a recorded stream.
- Cost figures come only from what each tool reports; the panel shows nothing rather than an estimate.

## Slices

Each slice is shippable, tested at the seams above, and smoke-tested live.

1. **Honest live core.** Runner heartbeat and liveness states; one-second change-driven refresh;
   phase progress bars and the overall bar; pipeline strip per ticket; finished agents collapsed into
   result lines. (Stories 1–6, 13, 14, 16–23.)
2. **Live agents.** Streamed agent logs and usage on results in the adapters; agent rows with tool,
   model, elapsed, latest action, context bar, tokens and cost; run totals; failed agents and failed
   handoff shown. (Stories 7–12, 24, 25, 71.)
3. **Keyboard and drill-down.** Navigation state, focusable rows, j/k/Enter/Esc, ticket view, agent view
   with live feed, help overlay, focus kept across refresh, narrow-width column dropping.
   (Stories 26–39, 50–57, 72, 73.)
4. **Control.** Stop command in the runner; action table; stop, resume, build, handoff retry, mark
   ready, ship hand-off, repeated findings; confirmations and action results. (Stories 40–49.)
5. **Band and notifications.** One-line band with progress, warning colour, one notification on
   needs-you and on finish. (Stories 67–70.)
6. **Factory screens.** Board, Runs (with time-left estimates from history) and Ship.
   (Stories 15, 58–66.)
