# agent-loop

Run your sprint's tickets in parallel with Claude Code. Each ticket is planned, built, checked by
independent reviewers and fixed until they agree. You only approve the pull requests.

- **Each session starts with a brief:** the board, the sprint goal, the decisions, the project
  knowledge, the open pull requests and the notes of earlier agents.
- **The loop does the tickets in parallel:** plan, implement, review, fix. Each ticket has its own
  git worktree. Tickets that depend on each other wait, then build on the finished one.
- **Review that converges:** your checks run first, then spec, correctness and standards
  reviewers, and a skeptic for each blocking finding. A fix round re-reviews only what the fix
  changed.
- **You approve and merge.** Nothing is pushed until you approve the exact push and pull request
  commands, once, in the ship skill. Nothing is merged by an agent.

**Cost:** a normal ticket takes about 6 to 8 agent calls, and each fix round about 4 to 5 more
(see [Permissions and cost](#permissions-and-cost)).

Trackers: Trello, GitHub Projects, Jira or a local `tickets.json` file. Repositories: GitHub. It
also runs on Codex and Cursor ([experimental](#also-runs-on-codex-and-cursor-experimental)).

**Before 1.0**, configuration keys can change between minor versions. The
[changelog](CHANGELOG.md) says how to update.

## How it works

```
session start ──► brief (board, sprint goal, decisions, knowledge, PRs, handoff notes)

sprint ──► plan all tickets ──► batch the tickets that do not overlap
             │
             └─ for each ticket, in parallel:
                  implement ──► checks + review ──► fix ──► re-review ──► handoff note
                                     (max. maxFixRounds fix rounds)

ship ──► stack, resolve conflicts (local) ──► you approve ──► push, pull requests ──► you merge
```

With `commitAtHandoff` on (the default), each ready ticket is committed locally at handoff. Push and
pull requests wait for your approval in the ship skill. With it off, the changes stay staged until
ship.

## Try it first

No board or credentials needed. In Claude Code:

```
/plugin marketplace add Juraj-Sulimanovic/agent-loop
/plugin install agent-loop@agent-loop
```

Then, in a session in any GitHub repository: run `/agent-loop:setup` and pick **File (no board
yet)**, ask the session to add two small tickets to `tickets.json` in the agent-loop folder, and
run `/agent-loop:sprint`. `/agent-loop:status` shows the result; nothing is pushed.

## Quick start

1. Install the plugin for your tool (see [Install](#install)).
2. Open a session in your repository.
3. Use the `setup` skill. Give it the URL of your board.
4. Write the sprint goal in `sprint.md`.
5. Use the `ticket` skill with `--plan` on one ticket. Read the plan.
6. Use the `sprint` skill to run all ready tickets.
7. Use the `status` skill to see the result.
8. Use the `ship` skill to open the pull requests.

## Install

### Claude Code

```
/plugin marketplace add Juraj-Sulimanovic/agent-loop
/plugin install agent-loop@agent-loop
/plugin install agent-loop-panel@agent-loop      # optional, see below
```

In Claude Code, the `sprint` and `ticket` skills run the loop as a Claude Code Workflow. Claude
Code shows its own progress view (`/workflows`): the phases, each agent with its model, tokens
and time, the arrow keys to look inside, and the keys to stop or pause.

The workflow also writes a line to that view at each stage boundary, for example
`#12: checks 1 passing`, `#12: review · 1 blocking, 2 minor`, `#12: ready to ship`.

The optional `agent-loop-panel` adds a band above the prompt with what each ticket does now. For a
Workflow run it reads the transcripts that Claude Code keeps for each agent, so it costs no tokens:
the running agents, the last tool call (for example `Edit runs.py · 20s ago`) and the size of the
change so far. It shows runs of the Python runner too. `/agent-loop-panel` opens its full pane.

### Also runs on Codex and Cursor (experimental)

Claude Code is the tested path. The same skills run on Codex and Cursor through the Python runner,
without the Workflow view or stacking in the same run.

#### Codex

```bash
codex plugin marketplace add Juraj-Sulimanovic/agent-loop
codex plugin add agent-loop@agent-loop
```

Approve the session hook of the plugin one time, in `/hooks`.

#### Cursor

```bash
git clone https://github.com/Juraj-Sulimanovic/agent-loop ~/.cursor/plugins/local/agent-loop
```

Reload Cursor (**Developer: Reload Window**). Make sure that the plugin shows in **Customize**.

- The plugin must be a real folder. A symbolic link to a different location does not load.
- On Enterprise plans, an administrator must enable **Allow Local Plugin Imports**.
- The session hook does not run in Cursor cloud agents.

Use the Agent window in the Cursor desktop app, with the repository open. Cloning the plugin
into `~/.cursor/plugins/local` loads it there, so set the repository up and run the loop from
that window. The Cursor CLI does not read that folder on its own. Pass `--plugin-dir` or enable
the folder in `~/.cursor/settings.json` to load it there.

### Requirements

- Python 3.10 or later. agent-loop uses only the standard library.
- `git` and the GitHub CLI (`gh`), logged in.
- The agent tools that you use, installed and logged in: `claude`, `codex` (`codex login`),
  `cursor-agent` (`cursor-agent login`).

## Set up a repository

Open a session in the repository. Use the `setup` skill (in Claude Code: `/agent-loop:setup`).
It finds the layout, the branch, the checks and the setup commands. It asks for the tracker, its
columns and the tool for each stage. Then it writes the configuration and runs `doctor` until all
checks pass.

Keep the tracker credentials in environment variables. Do not write them in a file.

| Tracker | Credentials |
|---|---|
| Trello | `TRELLO_KEY`, `TRELLO_TOKEN` |
| GitHub Projects | `gh auth refresh -s project` |
| Jira | `JIRA_EMAIL`, `JIRA_API_TOKEN` |
| File | None. Put the tickets in `tickets.json` in the agent-loop folder. |

Then write the sprint goal in `sprint.md`. The brief shows it in each session.

### Where the files are

agent-loop keeps its state out of your commits.

| Layout | State folder | Ticket worktrees |
|---|---|---|
| Plain clone | `<clone>/.git/agent-loop/` | `<clone>/../<repo>-worktrees/<id>` |
| Bare repository with worktrees | `<root>/.agent-loop/` | `<root>/<id>` |

The state folder holds the configuration, `sprint.md`, the knowledge, the decisions log, the
plans, the handoff notes and the runs.

## Skills

| Skill | Use it to |
|---|---|
| `setup [url]` | Configure the repository. |
| `brief` | Refresh the brief during a session. |
| `sprint [ids] [--plan]` | Run the loop on all ready tickets, or on the tickets you name. |
| `ticket <id> [--plan]` | Run the loop on one ticket, also when it is blocked. |
| `status [run]` | See which tickets are ready, which need you, and which waited. |
| `ingest <path>` | Add transcripts, documents or test files to the project knowledge. |
| `ship [ids]` | Put the ready tickets into PR stacks, then push and open the pull requests after your approval. |

In Claude Code, the skills are `/agent-loop:<skill>`. Codex and Cursor find them by name.

`--plan` stops after the planning step. To continue with the same plans, run
`agentloop.py run --resume <run> --build`.

The skills use `scripts/agentloop.py`. You can also use it directly. For the commands, run
`python3 scripts/agentloop.py --help`.

## Which tickets run

A ticket in the Ready column is **ready** when these conditions are true:

- It has no worktree with work in it and no open pull request.
- All its blockers are done, closed, archived or merged.

If every open blocker has an open pull request, and those pull requests are in one stack, the
ticket starts on the top branch of that stack. So it also has the pull requests that are stacked
above its blockers. A blocker with no pull request blocks the ticket. Blockers in two separate
stacks block it too, and the reason names the top branch of each stack.

agent-loop reads the blockers from Jira links and GitHub issue dependencies. On other trackers,
it reads `#123` references below a `Blockers` heading, or after "Blocked by" or "Depends on".

Two tickets that change the same file do not run in the same batch. The same rule applies to the
`exclusive` paths, for example lockfiles and migration folders. agent-loop holds the second
ticket for a later run and tells you why.

## Waiting tickets and stacked branches

With `commitAtHandoff` on (the default), a ticket that cannot start yet waits in the same run
instead of stopping. This works the same in a Claude Code Workflow run and in `agentloop.py run`
(Codex, Cursor, a terminal):

- it overlaps a running ticket's files, or its tracker says another ticket of this run blocks it;
- when that ticket is ready, a Python step has committed it on its branch (locally, not pushed);
- a stack step (`wf stack` in a Workflow run) moves the waiting ticket onto that commit, a planner
  plans it on the new code, and it starts. If it now overlaps another running ticket, it waits
  again and stacks on that one.

A ticket its tracker says waits is not planned before that: a plan made on the trunk, without the
code it builds on, would be thrown away. A ticket that waits because of an overlap was planned
first, since its plan's file list is how the overlap is found.

The result is a stack of branches, for example `#21 → #22 → #23`. The ship skill pushes them in
order and opens each PR against the branch below it.

When a ticket needs two tickets that are on separate branches, the stack step first puts one on
top of the other, in its own worktree, then moves the waiting ticket onto the top one. A conflict
or a failing check there goes to a resolve agent, and the ship skill runs the combine review on
what that agent changed. A branch that another ticket of the run builds on is never moved.

A ticket waits in a run only when each of its blockers is prepared in that run or has a pull
request in the one stack it starts on. When a blocker is skipped (it is blocked itself, or its
setup failed), the ticket is skipped too, and the reason names that blocker.

A waiting ticket is deferred to the next run when its blocker did not finish ready. It stops as
*needs you* when its blockers cannot be put in a line. With `commitAtHandoff` off, the loop
commits nothing, and an overlapping ticket waits for the next run.

The commit at handoff is made by `agentloop.py`, not by an agent, with your git identity, signing
and commit hooks. If a hook fails, the ticket needs you. Push and pull requests still wait for your
approval in the ship skill. In a repository whose `AGENTS.md` says that agents never commit, turn
this on only when you accept these local commits.

## Pull request stacks

The ship skill builds the stacks locally before it asks you. `pr.stack` sets their shape:

- `sprint`: one stack for the whole sprint. Tickets that build on each other keep their order.
  Independent tickets go on top, in the order they finished. If a ticket builds on a branch of
  your own open stack, the new stack goes on top of that stack. A ticket that builds on someone
  else's branch only targets that branch; it never joins their stack.
- `chains` (default): only tickets that build on another ticket are stacked. The rest target
  `main`.

In `sprint` mode, each ticket is rebased in its own worktree onto the ticket below it. A ticket is
one commit. If it has more (a fix you committed by hand), ship warns you and squashes them into one,
named after the handoff commit message, only after you confirm. So a rebase stops at most once:

- a conflict goes to one resolve agent. If it cannot resolve it, the rebase is aborted and you
  rebase that ticket by hand;
- then the checks run. If they fail, the branch is left as it is, conflicts resolved, for you to
  fix;
- when an agent changed code, one read-only combine review asks a single question: did combining
  the two tickets drop or change either one's behaviour? Findings are shown with the resolution
  diff when you approve; you decide.

A stopped ticket stops its stack there. Nothing in that stack is published until it is fixed;
ship offers to publish only the tickets below it if you ask. The next ship starts from the
beginning: tickets already on the one below do not move, and the fixed ticket is checked again.
`git -C <worktree> reflog` takes a branch back to before a ship.

You can rebase a ready ticket onto another branch by hand before you ship, for example onto one of
your open pull requests. Ship reads where each branch sits from git, not from the handoff note. It
tells you when the two differ, and it corrects the note. It also sets the ticket's risk from what
the ticket changes on top of its parent. If the ticket sits on a branch that has no pull request
and no ready ticket, ship stops and names that branch. It never squashes another branch's commits
into the ticket.

If you changed the branch of an open pull request below a ticket and did not push it, ship stops
and gives you the push command. It does not move the ticket back onto the pushed copy. A ticket
that you ran again for review feedback ships again into its open pull request.

With the GitHub CLI extension [`gh stack`](https://gh.io/stacks) (`pr.ghStack`, on by default), ship
links the pull requests into a stack on GitHub with `gh stack link`. Without it, the pull requests
are only chained, each on the branch below. Merging is up to you. To keep the stack in one line
after a branch changes, use **Rebase stack** on GitHub, or remove the ticket worktrees and use
`gh stack rebase` and `gh stack sync` from the main checkout.

## Review

Each ticket gets a review before it gets to you:

1. **Checks.** The runner runs the configured checks. When one fails, no reviewer runs: the fixer
   gets the check output, and the review starts once the checks pass.
2. **Reviewers.** Three reviewers work in parallel: **spec** (each acceptance criterion),
   **correctness** (edge cases, errors, data handling, tests) and **standards** (the rules of the
   repository; code smells are notes only). The runner lists the staged files that the plan did
   not name (lockfiles aside, `review.scopeIgnore`); the spec reviewer flags each one unless the
   ticket needs it, and the handoff note lists them (`outOfPlan:`).
3. **Skeptics.** For each blocking finding, a skeptic tries to show that it is wrong. The fixer
   gets only the confirmed findings.
4. **Pre-existing problems** in code that the change did not touch do not block. The handoff note
   lists them, so that you can make tickets for them.

The fix rounds converge. The fixer answers each finding and fixes all instances of the bug class.
A re-review examines only the last fix. If the same problem stays after a fix, the loop stops and
the ticket needs your decision.

**Risk.** A change to a file in `sensitivePaths` (CI, migrations, deployment, authentication,
billing) is high risk. It gets a security reviewer and three skeptics for each finding. The
`ship` skill shows its full diff and asks for a careful human review.

**Guidance.** A `REVIEW.md` file at the root of the repository tells the reviewers what is
important and what to skip. `agentloop.py findings` shows findings that occur again across runs,
so that you can fix them at the source.

Each handoff note has **Testing**, **Risk** and **How to revert**. The `ship` skill puts them in the
pull request when the template has these sections.

## Project knowledge

Keep meeting transcripts, client documents and test files in the project knowledge. They stay
in the state folder. They never go into the repository.

To add an item, use the `ingest` skill. It copies the files, makes a text version of each
`.docx`, `.xlsx`, `.csv` and `.pdf` file, and writes a summary. Then it proposes changes to the
repository documents and the tickets. It makes the changes only after your approval.

The brief lists each item in one line, without the content. The planner selects the items that a
ticket needs, and the later steps get their paths.

When you ship a ticket, agent-loop adds its decisions to `decisions.md`. The brief shows this
log in each session.

## Permissions and cost

**Permissions.** The agents work only in the ticket worktrees. They get these permissions:

| Tool | Edit steps (implement, fix) | Review step | Read steps (plan, handoff) |
|---|---|---|---|
| Claude Code | `--permission-mode auto` | `auto`, without the edit tools | `auto`, without the edit tools |
| Codex | `-s workspace-write`, plus the git folder of the repository | Same as the edit steps | `-s read-only` |
| Cursor | `--force --trust` | `--force --trust` | `--mode plan --trust` |

During a review, the runner compares the worktree before and after each reviewer. If a reviewer
changed a file, the runner adds a finding.

**Cost.** Each agent call uses tokens from your account with the tool. For each ticket, expect
these calls:

- normal ticket: 1 plan, 1 implement, 3 reviewers, 1 skeptic for each blocking finding,
  1 handoff;
- each fix round: 1 fix, 3 reviewers, the skeptics (a round with failing checks: 1 fix only);
- high-risk ticket: 4 reviewers, and 3 skeptics for each blocking finding.

To decrease the cost, decrease `review.lenses`, set `review.verify` to `false`, or decrease
`maxFixRounds`.

## Configuration

`setup` writes `config.json` in the state folder. These are the most important keys:

| Key | Default | Purpose |
|---|---|---|
| `repo` | from `origin` | The GitHub repository, `owner/name`. |
| `base` | `origin/main` | The branch that new work starts from. |
| `tracker` | Trello | The tracker type, its board and its columns (`ready`, `doing`, `review`, `done`). |
| `checks` | from the Makefile or `package.json` | The commands that must pass, for example `make lint`. |
| `setup` | from the lockfiles | The commands that prepare a new worktree. |
| `exclusive` | lockfiles, migrations | Paths that two tickets must not change in the same batch. |
| `sensitivePaths` | from the repository | Paths that make a ticket high risk. |
| `agents` | `{"default": "claude"}` | The tool for each stage: `plan`, `implement`, `review`, `fix`, `handoff`. |
| `agentModels` | `{}` | The model for each tool, for example `{"claude": "opus"}`. |
| `agentArgs` | `{}` | More command-line arguments for each tool. |
| `maxParallel` | `10` | The maximum number of tickets in one batch. |
| `maxFixRounds` | `2` | The maximum number of fix rounds for each ticket. |
| `commitAtHandoff` | `true` | Commit each ready ticket locally at handoff, so waiting tickets stack on it in the same run. |
| `review` | 3 lenses, verify, 3 votes | `lenses`, `verify`, `votes`, `file` (`REVIEW.md`), `scopeIgnore` (lockfiles: never outside the plan). |
| `pr` | the repository template | The pull request template, the ticket line, draft mode, `stack` (`chains` or `sprint`) and `ghStack`. |

## Runs

There are two engines for the same loop. They use the same prompts, review and handoff notes:

- **Claude Code:** a Workflow (`workflows/sprint.js`). `agentloop.py wf start` prepares the
  tickets and writes `runs/<run id>/workflow.js`, the workflow with the run's arguments inside,
  which the skill starts by path. Steps that need files or git go to
  `agentloop.py wf checks` and `wf handoff`.
- **Codex, Cursor, a terminal:** `agentloop.py run`. It runs each stage with the tool that the
  configuration names. With `--detach`, it runs in the background.

Each run has a folder in `runs/<run id>/` in the state folder. It contains `run.json` (the stage
of each ticket and the summary), `log.txt`, the prompt and result of each agent call, and the
findings of each review round. If a run stops, run `agentloop.py run --resume <run id>`. It
continues with the results that it has already.

## Troubleshooting

| Problem | Solution |
|---|---|
| The brief says "Board unavailable". | Set the tracker credentials in the shell that starts the agent tool. |
| GitHub Projects: "missing required scopes". | Run `gh auth refresh -s project`. |
| Codex stops with a missing API key. | Your Codex configuration uses a custom provider. Set its key, or set `"agentArgs": {"codex": ["--ignore-user-config"]}`. |
| Cursor asks if you trust the folder. | Update agent-loop. The runner gives `--trust` to Cursor for each worktree. |
| A ticket stays "in flight". | It has work in its worktree or an open pull request. Ship it, or remove the worktree. |

## Development

Run the tests:

```bash
python3 -m unittest discover -s tests
```

The tests need only Python and `git`. They do not call an agent tool.

To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately: see
[SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
