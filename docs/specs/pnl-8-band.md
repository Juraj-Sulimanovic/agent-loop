# PNL-8: the one-line band and notifications

Slice 5 of `docs/specs/panel.md` (stories 67–70). Tracker ticket: PNL-8 in the local file tracker.
Base: `main`, as of release 0.11.0.

## Where it stands

Most of PNL-8 already landed in 0.11.0, with the actions work (PNL-7):

- With one row, the band is one line: a mini progress bar, the busiest ticket and its stage, how many
  need you, elapsed time and, when there is history, the time left. With more rows it keeps the header
  and one line per ticket.
- The line turns to the warning colour when a ticket needs you.
- One notification when a ticket newly needs you, and one when the run finishes. A session that
  opens onto a run says nothing about what was already true.
- A finished or stopped run leaves the band after half an hour.

This spec covers what is still missing or wrong:

1. **A finished run reads badly.** Nothing is busy, so the busiest-ticket part is empty and the line
   shows an empty field between two separators (`▓▓▓▓▓ 16/16 ·  · 12m`). It never says the run is
   finished, or what it came to.
2. **The one-line band never names the liveness.** A quiet or stopped run differs from a running
   one only by colour. A stopped run shows a red line and gives no reason.
3. **The "finished" notification has no counts.** It says `Run <id> finished`, so the person has to
   open the pane to learn whether anything needs them.
4. **The band and notifications follow the run that is open, not the live one.** Opening a past run
   from the Runs screen swaps the one shared snapshot. While a past run is open, the band shows that
   run, and the live run's events are never announced: switching runs resets what was already
   announced.
5. **What was already announced lives in module memory.** After the panel reloads, that memory is
   gone. A reload causes no repeats, because the first look after it says nothing, but an event that
   happens across the reload is lost. The ticket asks for this to be kept in session state.

## Problem Statement

While a sprint runs, the person keeps working in the chat with the pane closed, and relies on the
band and on notifications to know when they are needed. Today the band can show a run they are
not running. It shows a finished run as a broken line, and a stopped run only as a colour. The
"finished" notification doesn't say whether anything waits for them. A ticket that needs them
while they look at an old run, or while the panel reloads, is never announced.

## Solution

The band and the notifications always follow the newest run, whatever the pane shows. The one-line
band names the run's state whenever it is not plainly running:
- quiet for N min;
- stopped, with the resume hint cut to fit;
- finished, with the ready / needs-you / deferred counts.

It never draws an empty field. The "finished" notification carries the same counts. The panel
keeps what it has announced in session state, per run, so a reload neither repeats an announcement
nor loses an event that happened meanwhile.

## User Stories

1. As a developer with the pane closed, I want the band to show the newest run even while the pane shows a past run, so that I keep following the sprint I started.
2. As a developer reading an old run in the Runs screen, I want to be told when a ticket of the live run needs me, so that looking back never hides what is happening now.
3. As a developer, I want a finished run's band line to say "finished" and give its ready, needs-you and deferred counts, so that I know at a glance whether to act.
4. As a developer, I want the band line never to show an empty field between separators, so that it reads as a sentence.
5. As a developer, I want a quiet run's band line to say "quiet for N min", so that I know it is alive and nothing has been written for a while.
6. As a developer, I want a stopped run's band line to say "stopped" and how to resume, cut to fit, so that I know the run needs me and what to do.
7. As a developer, I want the band line in the warning colour while a ticket needs me or the run is quiet, so that I notice without reading it.
8. As a developer, I want a stopped run's line in the error colour, so that a dead run stands out from a slow one.
9. As a developer, I want the finished notification to say how many tickets are ready, how many need me and how many were deferred, so that I can decide from the notification whether to switch back.
10. As a developer, I want a ticket that comes to need me to be announced exactly once, so that notifications stay worth reading.
11. As a developer, I want a run's finish announced exactly once, so that I am not told twice.
12. As a developer, I want no announcement repeated after the panel reloads, so that a reload is invisible.
13. As a developer, I want an event that happened while the panel reloaded to be announced after the reload, so that nothing slips by.
14. As a developer opening a session onto a run, I want what was already true not announced, so that a new session starts quietly.
15. As a developer starting a new run, I want its events announced from the start, even when an earlier run's events were announced, so that each run is tracked on its own.
16. As a developer with several tickets needing me in the same refresh, I want one notification that names them all, so that I am not flooded.
17. As a developer, I want the band to make way half an hour after a run finishes or stops, so that it does not take space for nothing.
18. As a developer with no run in the project, I want no band, so that the prompt area stays as it was.
19. As a developer on a narrow terminal, I want the one-line band to cut its least important parts first (time left, then elapsed) before the ticket name, so that the run's state and what needs me always show.
20. As a developer given more band rows, I want the header line to keep today's form (liveness, elapsed, phase counts, one line per ticket), so that a tall band shows more without changing meaning.

## Implementation Decisions

- **The band and notifications read the newest run.** The panel keeps two snapshots: the newest
  run, which drives the band, notifications and the pane opening when a sprint starts; and the run
  the pane shows, which is the newest unless a past run was opened. When no past run is open, both
  are the same snapshot, read once per tick. When one is, the viewed run is read as well. A past run
  is finished, so its parts are cached and re-reading it costs little.
- **The state of the one-line band:**
  - running: the progress bar, the busiest ticket and its stage, needs-you, elapsed, time left;
  - quiet: `quiet for N min` takes the busiest-ticket slot;
  - stopped: `stopped · resume: …` takes it;
  - finished: `finished · N ready · N need you · N deferred`, with zero parts left out. The progress
    bar stays.
  Each field is added only when it has text, so separators never surround nothing. The text comes
  from the same liveness and counts wording the pane header uses, so the two cannot drift apart.
- **Colour.** The line is in the warning colour when any ticket needs the person or the run is
  quiet, in the error colour when the run stopped, and in the liveness colour otherwise. The spec's
  layout rule: needs you and quiet are warning, failed or stopped is error.
- **Cutting to fit.** The line is built in priority order and cut at the end: state and busiest
  ticket, needs-you, elapsed, time left. The terminal's end truncation does the cutting, so the most
  important parts come first.
- **Notifications:**
  - newly needs you: `<refs> needs you` or `<refs> need you`, unchanged;
  - finished: `Run <id> finished · N ready · N need you · N deferred`, using the same counts text as
    the band.
- **What has been announced is kept in session state, per run.** A new panel atom (its own shape
  tag) records the run id, the ids already announced as needing the person, and whether the finish
  was announced. On the first look of a session, the atom is empty: the current state is recorded
  and nothing is announced. After a reload, the atom holds the last state, so only the difference
  is announced. A different run id replaces the record, and that run's first look is quiet unless
  the session saw the run start: a run that starts while the session watches is tracked from
  empty, so a ticket that needs the person in its first seconds is announced.
- **Unchanged:** the half-hour rule for leaving the band, the multi-row form, and the band making
  way when there is no run or a survey shows.

## Testing Decisions

- A good test mounts the band (or the pane) with a fake project, moves the fake clock, changes run
  files, and asserts on the drawn text and the notifications raised. It never reads the panel's
  atoms or calls view helpers directly.
- **One seam, the existing panel harness**: the mod test file that mounts the pane and band against
  mocked fs, process and clock, with the fixture run and its notification capture. No new seam.
- New tests:
  - a finished run's one-line band reads `finished · … ready …` and has no empty field;
  - quiet and stopped one-line bands name their state, in the warning and error colours;
  - the finished notification carries the counts;
  - opening a past run from Runs leaves the band on the newest run, and a ticket of the newest run
    that comes to need the person is still announced;
  - a reload (re-register the hooks with the session state kept) repeats nothing, and announces a
    ticket that came to need the person during the reload;
  - a run that starts while the session watches announces a needs-you in its first refresh;
  - a narrow one-line band keeps the state and needs-you and cuts the time left first.
- Prior art: the band tests ("one row of band is a single line…", "a short band keeps the header…"),
  "a ticket that comes to need you, and a run that finishes, are notified once each", and "a
  finished run older than half an hour leaves the band".

## Out of Scope

- Desktop and mobile layouts of the band.
- Notifications for other events: a failed agent, a review round's result, a quiet run.
- Sound, system notifications outside Claude Code, or notification settings.
- The Board, Runs and Ship screens themselves (PNL-9). This spec only stops them from taking over
  the band.

## Further Notes

- The local ticket file still lists PNL-4 to PNL-7 as Ready, but they landed in 0.11.0. Update the
  tracker before the sprint, so the loop does not pick them up again.
- `.git/agent-loop/config.json` still sets `base` to `origin/epic/software-factory`. Set it to
  `origin/main` before running PNL-8.
