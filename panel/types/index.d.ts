export type Phase = 'Plan' | 'Build' | 'Review' | 'Handoff'

// One step on a ticket's timeline: an agent stage (the reviewers and verifiers of one round are
// one step), or time spent waiting for other tickets.
export type Step = {
  name: string // plan, re-plan, implement, review, review 2, fix 1, handoff, waited, ...
  state: 'done' | 'running' | 'waiting' | 'failed'
  startMs: number
  endMs: number | null // null while it runs or waits
  marks?: { done: number; total: number } // a review round: its reviewers and verifiers
  note?: string // whom a wait was for
  result?: string // what a finished plan or review round came to: "5 files", "1 major, 8 minor"
  reason?: string // why a failed step failed, from the runner's log
  tokens?: number // what its finished agents reported, summed
  costUsd?: number
}

// An agent call that has started and not answered. What it does comes from its streamed log (the
// run model reads it); a tool that streams nothing readable leaves only the label, the tool and the time.
export type RunningAgent = {
  label: string
  startMs: number
  tool?: string
  model?: string
  action?: string // its latest tool call
  contextTokens?: number
  contextPct?: number // contextTokens of the model's window, when the window is known
}

export type Usage = { tokens: number; costUsd: number | null; agents: number } // only reported numbers

export type TicketRow = {
  id: string
  ref: string
  name: string
  phase: Phase | 'Done'
  stage: string
  status: string
  rounds: number
  risk: 'high' | 'normal'
  why: string
  running: RunningAgent[]
  steps: Step[]
  diff: string // the size of the ticket's change so far
}

export type PhaseCount = { name: Phase; done: number; total: number }

// The run model's liveness rules: finished > stopped (stale heartbeat and the runner's pid gone)
// > quiet (alive, nothing written for 10 min) > running.
export type Liveness = 'running' | 'quiet' | 'stopped' | 'finished'

// The run snapshot the runner writes to <run>/snapshot.json and `supersprint.py snapshot` prints
// (scripts/runmodel.py). The panel reads it and builds none of it; its keys and wording are the
// run model's.
export type Snapshot = {
  shape: string // 'run-snapshot-1': a shape the panel does not know is declined, never misread
  runId: string
  liveness: Liveness
  planOnly: boolean // a --plan run: the build has not started
  startedMs: number
  lastChangeMs: number // run.json, log.txt or an agent log last written
  finishedMs: number | null
  nowMs: number // the clock at the last refresh; it moves every second while the run is live
  tools: string
  phases: PhaseCount[]
  progress: { done: number; total: number } // phases passed over all tickets
  counts: { ready: number; needsHuman: number; deferred: number }
  tickets: TicketRow[]
  usage: Usage // the finished agents of the run, summed
  estimateMs: number | null // time left, from the median stage durations of recent finished runs; null with no history
  log: string[]
  writtenAtMs: number // when the runner wrote it, or the CLI built it
  pid?: number // the runner's process, when known
  countsText: string // "1 ready · 1 needs you · 2 deferred", zero parts left out
  livenessLabel: string // "running", "quiet for 11m (agents may still be working)", "stopped · resume: …", "finished 11:40 · …"
  quietMinutes?: number // only while quiet: whole minutes since the last change
}

// --- navigation (kept in session state, so a reload keeps the person's place) ---

// What the person opened: a ticket of the run, or one agent call of a ticket.
export type NavItem = { kind: 'ticket'; id: string } | { kind: 'agent'; id: string; label: string }

export type Place = 'board' | 'runs' | 'run' | 'ship'

export type Nav = {
  place: Place // 1–4: board, runs, the run, ship
  stack: NavItem[] // empty on the run screen: the run; the last item is the one shown
  focus: Record<string, string> // screen key -> the key of the row focused there
  filter: string // tickets whose id, ref or name hold it
  filtering: boolean // the filter field is open
  help: boolean // the help overlay is open
  expanded: boolean // an agent's whole prompt shows, not its first lines
  pending: string | null // an action id waiting for its confirming second press
  notice: string // the last action's confirmation or result
  selected: string[] // ticket ids marked on the board or the ship screen
  viewRun: string | null // a past run opened from Runs; null is the newest
  findings: boolean // the recurring-findings overlay is open
}

// The factory screens: `supersprint.py factory` (runmodel.factory), asked on a slow cadence and cached.
// Its `errors` are left out.
export type BoardColumn = 'Ready' | 'Blocked' | 'In a run' | 'Needs you' | 'Ready to ship'

export type BoardCard = { id: string; ref: string; name: string; column: BoardColumn; reason: string }

export type PastRun = {
  id: string
  outcome: string // finished, stopped, running, ...
  startedMs: number
  durationMs: number
  costUsd: number | null
  tickets: number
  ready: number
  needsYou: number
}

export type ShipCard = {
  id: string
  ref: string
  title: string
  commit: string // the commit message, first line
  risk: string
  stack: string // which stack, and its place in it: "1 of 3"
  pr: string // set once it has been shipped
  status: string // ready or shipped
}

export type Factory = { board: BoardCard[]; runs: PastRun[]; ship: ShipCard[]; at: number }

// --- detail of one opened item: `supersprint.py detail` (runmodel.Detailer), asked when it opens and
// again while it shows. Its full `diff` and `pr` are left out: the panel shows the diff stat ---

export type Finding = {
  severity: string
  file: string
  line: number | null
  issue: string
  lens: string
  verified: boolean // a skeptic confirmed it
  refuted: boolean // a skeptic refuted it: nobody acted on it
}

export type ReviewRound = {
  round: number // 0 for the first review
  findings: Finding[]
  fix?: { label: string; summary: string } // the fix round these findings started, once it answered
}

// One agent call of a ticket, in the order they started.
export type AgentCall = { label: string; state: 'running' | 'done' | 'failed'; startMs: number; endMs: number | null }

export type TicketDetail = {
  kind: 'ticket'
  id: string
  ref: string
  name: string
  plan: { summary: string; files: string[] } | null
  rounds: ReviewRound[]
  agents: AgentCall[]
  handoff: string // the handoff note (Markdown), once written
  diffStat: string // git diff --stat against the ticket's base
  branch: string
  worktree: string
  base: string
  commit: string
}

export type FeedLine = { kind: 'tool' | 'text' | 'result'; text: string }

export type AgentDetail = {
  kind: 'agent'
  id: string
  ref: string
  label: string
  state: AgentCall['state']
  startMs: number
  endMs: number | null
  tool?: string
  model?: string
  prompt: string // the prompt it was given, maybe cut short
  promptLines: number // all its lines
  feed: FeedLine[] // its stream, newest last
  answer: string | null // its structured answer, as JSON
  usage: { tokens?: number; costUsd?: number; durationMs?: number; exitCode?: number } | null
  reason?: string // why it failed, from the runner's log
}

export type Detail = TicketDetail | AgentDetail

// What the panel has told the person about the newest run: kept in session state, so a reload of
// the panel neither repeats an announcement nor loses an event that happened meanwhile.
export type Announced = {
  runId: string | null // null: the session looked and found no run
  needs: string[] // ticket ids already announced as needing the person
  finished: boolean // the run's finish was announced (or already true at the first look)
}

declare module 'claude-code' {
  interface PluginState {
    supersprint: {
      snapshot: Shaped<Snapshot | null> // the run the pane shows: the newest, or a past run opened from Runs
      newest: Shaped<Snapshot | null> // the newest run: the band, the notifications and the pane opening on a start
      announced: Shaped<Announced | null>
      nav: Shaped<Nav>
      detail: Shaped<Detail | null>
      factory: Shaped<Factory | null>
      findings: Shaped<string>
    }
  }
}
