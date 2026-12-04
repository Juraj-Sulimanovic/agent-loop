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

// An agent call that has started and not answered. What it does comes from its streamed log;
// a tool that streams nothing readable leaves only the label, the tool and the time.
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

// The runner's liveness rules (runner.liveness): finished > stopped (stale heartbeat and the
// runner's pid gone) > quiet (alive, nothing written for 10 min) > running.
export type Liveness = 'running' | 'quiet' | 'stopped' | 'finished'

export type Snapshot = {
  runId: string
  liveness: Liveness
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
  log: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'agent-loop-panel': { snapshot: Shaped<Snapshot | null> }
  }
}
