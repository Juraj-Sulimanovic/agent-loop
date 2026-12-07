import type { EngineInterface } from 'claude-code'

import type {
  AgentCall,
  AgentDetail,
  BoardCard,
  BoardColumn,
  Detail,
  Factory,
  FeedLine,
  Finding,
  Liveness,
  NavItem,
  PastRun,
  Phase,
  PhaseCount,
  ReviewRound,
  RunningAgent,
  ShipCard,
  Snapshot,
  Step,
  TicketDetail,
  TicketRow,
  Usage,
} from '../types'

import { events, feed, parse, toolOf, windowOf } from './activity'

// The run reader: the only code that knows the run folder. The runner writes
// <state>/runs/<id>/run.json, heartbeat.json every few seconds while it is alive, log.txt, and per
// agent call <ticket>.<label>.prompt.md when it starts, <ticket>.<label>.log while it runs and
// <ticket>.<label>.json when it finishes. Git gives the size of each ticket's change so far.

export const PHASES: readonly Phase[] = ['Plan', 'Build', 'Review', 'Handoff']
// The runner's own numbers (scripts/runner.py: HEARTBEAT_SECONDS, STALE_BEATS, QUIET_SECONDS).
const STALE_MS = 3 * 5 * 1000
export const QUIET_MS = 10 * 60 * 1000
const DIFF_EVERY_MS = 10 * 1000
const TAIL_BYTES = 64 * 1024 // of a running agent's log: enough for its last few events
const LONG_TAIL_BYTES = 512 * 1024 // when one huge event (a big file read) fills the short tail

type RunJson = {
  id?: string
  started?: string
  created?: string
  finished?: string | null
  planOnly?: boolean
  pid?: number
  agents?: Record<string, string | null>
  prepared?: { id: string; ref?: string; worktree?: string; branch?: string; base?: string }[]
  tickets?: Record<string, { ref?: string; name?: string; stage?: string; status?: string; rounds?: number; risk?: string; why?: string; commit?: string }>
}

type Entry = { name: string; size: number; mtimeMs: number }

// What a refresh can reuse while the run folder has not changed.
type Parsed = { dir: string; sig: string; run: RunJson; entries: Map<string, Entry>; log: string[] }

const cache: {
  stateDir?: string | null
  newest?: { name: string; mtimeMs: number; at: number }
  parsed: Map<string, Parsed> // by run folder: the newest run and the one the pane shows, the last used last
  diffs: Map<string, { at: number; value: string }>
  // The four below are keyed by `<run dir>/<file>`: a ticket run again in a later run has the same file names.
  results: Map<string, { mtimeMs: number; summary: string }> // finished plan and review-round files, summed up
  usage: Map<string, { mtimeMs: number; usage: Reported | null }> // what each finished agent reported
  tools: Map<string, string | undefined> // each agent log's tool, from its header
  tails: Map<string, { size: number; activity: Omit<RunningAgent, 'label' | 'startMs'> }>
  medians?: { at: number; dir: string; values: Record<string, number> }
} = { parsed: new Map(), diffs: new Map(), results: new Map(), usage: new Map(), tools: new Map(), tails: new Map() }

// The `usage` the runner saves on an agent's result file (adapters.usage_of): reported numbers only.
type Reported = {
  tool?: string
  model?: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  costUsd?: number
  contextWindow?: number
}

const tokensOf = (u: Reported) => (u.inputTokens ?? 0) + (u.outputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)

export function forget() {
  cache.stateDir = undefined
  cache.newest = undefined
  cache.parsed.clear()
  cache.diffs.clear()
  cache.results.clear()
  cache.usage.clear()
  cache.tools.clear()
  cache.tails.clear()
  cache.medians = undefined
  lastDetail = null
}

// An agent result file: <ticket>.<label>.json, not a round, checks or the run's own files.
const isResult = (name: string) => /^[^.]+\.[^.]+\.json$/.test(name) && !/\.(round\d+|checks)\.json$/.test(name)

async function reported($: EngineInterface, dir: string, entry: Entry): Promise<Reported | null> {
  const key = `${dir}/${entry.name}`
  const known = cache.usage.get(key)
  if (known && known.mtimeMs === entry.mtimeMs) return known.usage
  let usage: Reported | null = null
  try {
    const u = JSON.parse(await $.fs.read(`${dir}/${entry.name}`))?.usage
    if (u && typeof u === 'object') usage = u
  } catch {
    usage = null
  }
  cache.usage.set(key, { mtimeMs: entry.mtimeMs, usage })
  return usage
}

// What a running agent is doing: its log's tool (from the header, read once) and the tail's events.
// Only the tail is read, and again only when the log has grown.
async function activity($: EngineInterface, dir: string, entry: Entry, learned: Map<string, number>) {
  const key = `${dir}/${entry.name}`
  const known = cache.tails.get(key)
  if (known && known.size === entry.size) return known.activity
  if (cache.tools.get(key) === undefined) {
    // read again until the header is there: a log just created may still be empty
    const head = await $.fs.read(`${dir}/${entry.name}`, { offset: 0, length: 512 }).catch(() => '')
    cache.tools.set(key, toolOf(String(head)))
  }
  const tool = cache.tools.get(key)
  let evs: Record<string, any>[] = []
  for (const bytes of [TAIL_BYTES, LONG_TAIL_BYTES]) {
    const offset = Math.max(0, entry.size - bytes)
    const text = await $.fs.read(`${dir}/${entry.name}`, { offset, length: entry.size - offset }).catch(() => '')
    evs = events(String(text), offset > 0)
    if (evs.length || offset === 0) break
  }
  const got = parse(tool, evs)
  const window = got.contextWindow ?? windowOf(got.model, learned)
  const result: Omit<RunningAgent, 'label' | 'startMs'> = {
    ...(tool ? { tool } : {}),
    ...(got.model ? { model: got.model } : {}),
    ...(got.action ? { action: got.action } : {}),
    ...(got.contextTokens !== undefined ? { contextTokens: got.contextTokens } : {}),
    ...(got.contextTokens !== undefined && window ? { contextPct: Math.min(100, Math.round((got.contextTokens / window) * 100)) } : {}),
  }
  cache.tails.set(key, { size: entry.size, activity: result })
  return result
}

// The tool the run gave a stage, for an agent whose log says nothing yet.
function stageTool(label: string, agents: Record<string, string | null> | undefined): string | undefined {
  const stage = /^plan/.test(label) ? 'plan' : /^(review|verify)/.test(label) ? 'review' : /^fix/.test(label) ? 'fix' : /^handoff/.test(label) ? 'handoff' : label === 'implement' ? 'implement' : ''
  return (stage && agents?.[stage]) || agents?.default || undefined
}

const PICK_EVERY_MS = 5000 // how often to look for a newer run than the one shown

// What a finished step came to, in a few words: a plan's files, a review round's findings.
async function summarize($: EngineInterface, dir: string, entry: Entry): Promise<string> {
  const key = `${dir}/${entry.name}`
  const known = cache.results.get(key)
  if (known && known.mtimeMs === entry.mtimeMs) return known.summary
  let summary = ''
  try {
    const data = JSON.parse(await $.fs.read(`${dir}/${entry.name}`))
    if (/\.plan\d*\.json$/.test(entry.name)) {
      const n = Array.isArray(data.files) ? data.files.length : 0
      summary = `${n} file${n === 1 ? '' : 's'}`
    } else {
      const found: { severity?: string }[] = Array.isArray(data.findings) ? data.findings : []
      const by = ['blocker', 'major', 'minor'].map(sev => [sev, found.filter(f => f.severity === sev).length] as const).filter(([, n]) => n)
      summary = by.length ? by.map(([sev, n]) => `${n} ${sev}`).join(', ') : 'no findings'
    }
  } catch {
    summary = ''
  }
  cache.results.set(key, { mtimeMs: entry.mtimeMs, summary })
  return summary
}

const parent = (dir: string) => dir.replace(/\/[^/]+\/?$/, '') || '/'

async function findStateDir($: EngineInterface): Promise<string | null> {
  const root: string = await $.session.root()
  for (let dir = root; ; dir = parent(dir)) {
    if (await $.fs.exists(`${dir}/.agent-loop/config.json`)) return `${dir}/.agent-loop`
    if (dir === '/' || dir === parent(dir)) break
  }
  const git = await $.process.run(['git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  const common = git.exitCode === 0 ? git.stdout.trim() : ''
  if (common && (await $.fs.exists(`${common}/agent-loop/config.json`))) return `${common}/agent-loop`
  return null
}

// How big the ticket's change is so far, staged or not, and the files it added.
async function diffSize($: EngineInterface, worktree: string): Promise<string> {
  const stat = await $.process.run(['git', '-C', worktree, 'diff', 'HEAD', '--shortstat'])
  const added = await $.process.run(['git', '-C', worktree, 'ls-files', '--others', '--exclude-standard'])
  const m = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(stat.stdout)
  const fresh = added.exitCode === 0 ? added.stdout.split('\n').filter(Boolean).length : 0
  const parts = m ? [`${m[1]} file${m[1] === '1' ? '' : 's'} +${m[2] ?? 0} −${m[3] ?? 0}`] : []
  if (fresh) parts.push(`${fresh} new`)
  return parts.join(', ')
}

async function cachedDiff($: EngineInterface, worktree: string, now: number): Promise<string> {
  const known = cache.diffs.get(worktree)
  if (known && now - known.at < DIFF_EVERY_MS) return known.value
  const value = await diffSize($, worktree)
  cache.diffs.set(worktree, { at: now, value })
  return value
}

export function phaseOf(stage: string): TicketRow['phase'] {
  if (stage === 'done' || stage === 'planned' || stage === 'stopped') return 'Done'
  if (stage === 'queued' || stage === 'waiting' || /^plan\d*$/.test(stage)) return 'Plan'
  if (stage === 'implement' || /^fix\d*$/.test(stage) || /^resolve\d*$/.test(stage)) return 'Build'
  if (/^handoff\d*$/.test(stage)) return 'Handoff'
  return 'Review' // review*, verify*, checks
}

// The step an agent label belongs to: the reviewers and verifiers of one round are one step.
function stepOf(label: string): { key: string; name: string } {
  let m: RegExpExecArray | null
  if ((m = /^plan(\d*)$/.exec(label))) return { key: label, name: m[1] ? 're-plan' : 'plan' }
  if ((m = /^(?:review|verify)(\d*)-/.exec(label))) {
    const round = Number(m[1] || 0)
    return { key: `review${round}`, name: round ? `review ${round + 1}` : 'review' }
  }
  if ((m = /^fix(\d+)$/.exec(label))) return { key: label, name: `fix ${m[1]}` }
  if (/^handoff\d*$/.test(label)) return { key: 'handoff', name: 'handoff' }
  if (/^resolve\d*$/.test(label)) return { key: 'resolve', name: 'resolve' }
  return { key: label, name: label }
}

const logTime = (line: string) => Date.parse(line.slice(0, 19)) // the runner logs local ISO seconds

function timeline(
  id: string,
  ref: string,
  stage: string,
  entries: Map<string, Entry>,
  log: string[],
  failed: Map<string, string>, // "<ref> <label>" -> why, from the log
  lastChange: number,
  isOver: boolean, // the ticket or the run has ended: nothing of it still runs
  summaries: Map<string, string>,
  usage: Map<string, Reported>, // result file name -> what the agent reported
): { steps: Step[]; running: RunningAgent[] } {
  type Group = { name: string; start: number; end: number; done: number; total: number; failed: number; reason?: string; tokens: number; cost: number; costs: number }
  const groups = new Map<string, Group>()
  const running: RunningAgent[] = []
  for (const [name, entry] of entries) {
    if (!name.startsWith(`${id}.`) || !name.endsWith('.prompt.md')) continue
    const label = name.slice(id.length + 1, -'.prompt.md'.length)
    const result = entries.get(`${id}.${label}.json`)
    const { key, name: stepName } = stepOf(label)
    const g = groups.get(key) ?? { name: stepName, start: entry.mtimeMs, end: 0, done: 0, total: 0, failed: 0, tokens: 0, cost: 0, costs: 0 }
    g.start = Math.min(g.start, entry.mtimeMs)
    g.total++
    if (result) {
      g.done++
      g.end = Math.max(g.end, result.mtimeMs)
      const u = usage.get(result.name)
      if (u) {
        g.tokens += tokensOf(u)
        if (typeof u.costUsd === 'number') (g.cost += u.costUsd), g.costs++
      }
    } else if (isOver || failed.has(`${ref} ${label}`)) {
      g.failed++
      g.end = Math.max(g.end, entry.mtimeMs)
      g.reason ??= failed.get(`${ref} ${label}`)
    } else {
      running.push({ label, startMs: entry.mtimeMs })
    }
    groups.set(key, g)
  }

  const steps: Step[] = [...groups.entries()].map(([key, g]) => {
    const isOpen = g.done + g.failed < g.total
    const state: Step['state'] = isOpen ? 'running' : g.failed ? 'failed' : 'done' // a failed reviewer fails its round
    const round = /^review(\d+)$/.exec(key)
    const result = state === 'done' ? summaries.get(round ? `${id}.round${round[1]}.json` : `${id}.${key}.json`) : undefined
    return {
      name: g.name,
      state,
      startMs: g.start,
      endMs: isOpen ? null : g.end,
      ...(key.startsWith('review') ? { marks: { done: g.done, total: g.total } } : {}),
      ...(result ? { result } : {}),
      ...(state === 'failed' && g.reason ? { reason: g.reason } : {}),
      ...(g.tokens ? { tokens: g.tokens } : {}),
      ...(g.costs ? { costUsd: g.cost } : {}),
    }
  })

  // Waits come from the log: "<ref>: waits for X" until the ticket's next step starts.
  for (const line of log) {
    const m = /^\S+ (\S+): waits for (.+)$/.exec(line)
    if (!m || m[1] !== ref) continue
    const start = logTime(line)
    if (Number.isNaN(start)) continue
    const next = steps.filter(s => s.startMs >= start).sort((a, b) => a.startMs - b.startMs)[0]
    const isWaiting = !next && stage === 'waiting' && !isOver
    steps.push({ name: 'waited', state: isWaiting ? 'waiting' : 'done', startMs: start, endMs: isWaiting ? null : (next?.startMs ?? lastChange), note: m[2] })
  }
  steps.sort((a, b) => a.startMs - b.startMs)
  running.sort((a, b) => a.label.localeCompare(b.label))
  return { steps, running }
}

async function readParsed($: EngineInterface, dir: string): Promise<Parsed | null> {
  const listing = await $.fs.list(dir)
  const sig = listing
    .filter(e => e.kind === 'file' && e.name !== 'heartbeat.json')
    .map(e => `${e.name}:${e.size}:${e.mtimeMs}`)
    .sort()
    .join('|')
  const entries = new Map(listing.filter(e => e.kind === 'file').map(e => [e.name, { name: e.name, size: e.size, mtimeMs: e.mtimeMs }]))
  const known = cache.parsed.get(dir)
  if (known && known.sig === sig) return keep({ ...known, entries }) // only the heartbeat moved
  let run: RunJson
  try {
    run = JSON.parse(await $.fs.read(`${dir}/run.json`))
  } catch {
    return known ? keep(known) : null // caught mid-write on an old runner; the next refresh reads it
  }
  const log = (await $.fs.read(`${dir}/log.txt`).catch(() => '')).split('\n').filter(Boolean)
  return keep({ dir, sig, run, entries, log })
}

// Two runs are read on each refresh at most: the newest, and a past one the pane shows. Keep the
// two used last; an older one is read again if it is opened again.
const PARSED_KEPT = 2
function keep(p: Parsed): Parsed {
  cache.parsed.delete(p.dir)
  cache.parsed.set(p.dir, p)
  for (const dir of cache.parsed.keys()) {
    if (cache.parsed.size <= PARSED_KEPT) break
    cache.parsed.delete(dir)
  }
  return p
}

async function pidAlive($: EngineInterface, pid: number | undefined): Promise<boolean> {
  if (!pid) return false
  const r = await $.process.run(['kill', '-0', String(pid)]).catch(() => ({ exitCode: 1 }))
  return r.exitCode === 0
}

const KINDS = ['plan', 'implement', 'review', 'handoff'] as const
const MEDIAN_EVERY_MS = 10_000
const SKIP_ESTIMATE = new Set(['ready', 'deferred', 'stopped', 'planned', 'needs-human'])

function kindOfLabel(label: string): string | null {
  if (/^plan\d*$/.test(label)) return 'plan'
  if (label === 'implement') return 'implement'
  if (/^(review|verify)/.test(label)) return 'review'
  if (/^fix\d+$/.test(label)) return 'fix'
  if (/^handoff\d*$/.test(label)) return 'handoff'
  return null
}

function kindOfStep(name: string): string | null {
  if (name === 'plan' || name === 're-plan') return 'plan'
  if (name === 'implement') return 'implement'
  if (name.startsWith('review')) return 'review'
  if (name.startsWith('fix')) return 'fix'
  if (name === 'handoff') return 'handoff'
  return null
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const i = Math.floor(s.length / 2)
  return s.length % 2 ? (s[i] as number) : ((s[i - 1] as number) + (s[i] as number)) / 2
}

// How long the same stages took in recent finished runs. The live run is left out. Cached: it
// shells out to nothing, but listing every run on each tick would still add up.
async function stageMedians($: EngineInterface, runsDir: string, skip: string, now: number): Promise<Record<string, number>> {
  const known = cache.medians
  if (known && known.dir === runsDir && now - known.at < MEDIAN_EVERY_MS) return known.values
  const samples: Record<string, number[]> = {}
  const dirs = (await $.fs.list(runsDir)).filter(e => e.kind === 'dir' && e.name !== skip).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 10)
  for (const dir of dirs) {
    let finished = false
    try {
      finished = Boolean(JSON.parse(await $.fs.read(`${runsDir}/${dir.name}/run.json`)).finished)
    } catch {
      continue
    }
    if (!finished) continue
    const files = await $.fs.list(`${runsDir}/${dir.name}`)
    const byName = new Map(files.map(f => [f.name, f]))
    for (const file of files) {
      const m = /^[^.]+\.([^.]+)\.json$/.exec(file.name)
      if (!m || !isResult(file.name)) continue
      const prompt = byName.get(file.name.replace(/\.json$/, '.prompt.md'))
      if (!prompt) continue
      const took = file.mtimeMs - prompt.mtimeMs
      const kind = kindOfLabel(m[1] ?? '')
      if (!kind || kind === 'fix' || took <= 0 || took > 6 * 60 * 60 * 1000) continue
      ;(samples[kind] ??= []).push(took)
    }
  }
  const values: Record<string, number> = {}
  for (const [kind, xs] of Object.entries(samples)) values[kind] = median(xs)
  cache.medians = { at: now, dir: runsDir, values }
  return values
}

// The time the open tickets still need: the median of each stage they have not finished, and the
// remainder of the one they are in. The run's estimate is the longest of those, since tickets run
// together. No history for a stage a ticket still has to pass, and no estimate is shown.
function timeLeft(tickets: TicketRow[], medians: Record<string, number>, now: number): number | null {
  const open = tickets.filter(t => t.phase !== 'Done' && !SKIP_ESTIMATE.has(t.status))
  if (!open.length || !KINDS.some(k => medians[k] !== undefined)) return null
  let worst = 0
  for (const t of open) {
    const done = new Set<string>()
    let running: { kind: string; elapsed: number } | null = null
    for (const step of t.steps) {
      const kind = kindOfStep(step.name)
      if (!kind || kind === 'fix') continue
      if (step.state === 'done') done.add(kind)
      else if (step.state === 'running') running = { kind, elapsed: now - step.startMs }
    }
    if (/^fix\d*$/.test(t.stage)) done.delete('review')
    let total = 0
    for (const kind of KINDS) {
      if (done.has(kind)) continue
      const med = medians[kind]
      if (med === undefined) return null
      total += running?.kind === kind ? Math.max(0, med - running.elapsed) : med
    }
    worst = Math.max(worst, total)
  }
  return worst > 0 ? worst : null
}

export async function load($: EngineInterface, viewRun?: string | null): Promise<Snapshot | null> {
  if (cache.stateDir === undefined) cache.stateDir = await findStateDir($)
  if (!cache.stateDir) return null
  const runsDir = `${cache.stateDir}/runs`
  if (!(await $.fs.exists(runsDir))) return null

  // The newest run: the run.json written last. Looked up again every few seconds, not every tick.
  const now = await $.clock.now()
  if (!cache.newest || now - cache.newest.at >= PICK_EVERY_MS) {
    let newest: { name: string; mtimeMs: number } | undefined
    for (const entry of await $.fs.list(runsDir)) {
      if (entry.kind !== 'dir') continue
      const stat = await $.fs.stat(`${runsDir}/${entry.name}/run.json`).catch(() => undefined)
      if (stat && (!newest || stat.mtimeMs > newest.mtimeMs)) newest = { name: entry.name, mtimeMs: stat.mtimeMs }
    }
    cache.newest = newest && { ...newest, at: now }
  }
  const newest = cache.newest
  const name = viewRun || newest?.name
  if (!name) return null
  const dir = `${runsDir}/${name}`
  const parsed = await readParsed($, dir)
  if (!parsed) return null
  const { run, entries, log } = parsed

  const changes = [...entries.values()].filter(e => e.name === 'run.json' || e.name === 'log.txt' || e.name.endsWith('.log')).map(e => e.mtimeMs)
  const lastChange = Math.max(0, ...changes)
  const startedMs = Date.parse(run.started ?? run.created ?? '') || entries.get('run.json')?.mtimeMs || lastChange
  const finishedMs = run.finished ? Date.parse(run.finished) || lastChange : null
  const beat = entries.get('heartbeat.json')?.mtimeMs
  let liveness: Liveness
  if (finishedMs !== null) liveness = 'finished'
  // a run just created has no heartbeat yet, and for a moment no pid: not stopped
  else if ((beat === undefined || now - beat > STALE_MS) && now - startedMs > STALE_MS && !(await pidAlive($, run.pid))) liveness = 'stopped'
  else liveness = now - lastChange >= QUIET_MS ? 'quiet' : 'running'

  // An agent call that failed leaves a prompt without a result: the log says so, and why.
  const failed = new Map<string, string>()
  for (const line of log) {
    const m = /^\S+ (\S+) (\S+) failed: (.*)$/.exec(line)
    if (m) failed.set(`${m[1]} ${m[2]}`, m[3] ?? '')
  }

  // What the finished agents reported: per result file, the run's totals, and the context windows
  // they name, for the bars of running agents on the same model.
  const usage = new Map<string, Reported>()
  const learned = new Map<string, number>()
  const total: Usage = { tokens: 0, costUsd: null, agents: 0 }
  for (const entry of entries.values()) {
    if (!isResult(entry.name)) continue
    const u = await reported($, dir, entry)
    if (!u) continue
    usage.set(entry.name, u)
    total.tokens += tokensOf(u)
    total.agents++
    if (typeof u.costUsd === 'number') total.costUsd = (total.costUsd ?? 0) + u.costUsd
    if (u.model && typeof u.contextWindow === 'number') learned.set(u.model, u.contextWindow)
  }
  const order = (run.prepared ?? []).map(t => t.id)
  const ids = [...order, ...Object.keys(run.tickets ?? {}).filter(id => !order.includes(id))]
  const refs = new Map(ids.map(id => [id, run.tickets?.[id]?.ref ?? `#${id}`]))

  const summaries = new Map<string, string>()
  for (const entry of entries.values()) {
    if (/\.(plan\d*|round\d+)\.json$/.test(entry.name)) summaries.set(entry.name, await summarize($, dir, entry))
  }

  const tickets: TicketRow[] = []
  for (const id of ids) {
    const t = run.tickets?.[id] ?? {}
    const stage = t.stage ?? 'queued'
    const ref = refs.get(id) as string
    const phase = phaseOf(stage)
    const isOver = phase === 'Done' || liveness === 'finished' || liveness === 'stopped'
    const { steps, running: started } = timeline(id, ref, stage, entries, log, failed, lastChange, isOver, summaries, usage)
    const running: RunningAgent[] = []
    for (const agent of started) {
      const logEntry = entries.get(`${id}.${agent.label}.log`)
      const seen = logEntry ? await activity($, dir, logEntry, learned) : {}
      const tool = seen.tool ?? stageTool(agent.label, run.agents)
      running.push({ ...agent, ...seen, ...(tool ? { tool } : {}) })
    }
    const worktree = run.prepared?.find(p => p.id === id)?.worktree
    tickets.push({
      id,
      ref,
      name: t.name ?? '',
      phase,
      stage,
      status: t.status ?? '',
      rounds: t.rounds ?? 0,
      risk: t.risk === 'high' ? 'high' : 'normal',
      why: t.why ?? '',
      running,
      steps,
      diff: worktree && phase !== 'Done' && phase !== 'Plan' ? await cachedDiff($, worktree, now) : '',
    })
  }

  // A ticket is in the batch once its implementer started; the later phases count only those.
  const built = tickets.filter(t => entries.has(`${t.id}.implement.prompt.md`) || (t.phase !== 'Plan' && t.status !== 'deferred'))
  const index = (t: TicketRow) => (t.phase === 'Done' ? PHASES.length : PHASES.indexOf(t.phase))
  const phases: PhaseCount[] = PHASES.map((name, i) => {
    const pool = name === 'Plan' ? tickets : built
    return { name, done: pool.filter(t => index(t) > i).length, total: pool.length }
  })
  const counted = tickets.filter(t => t.status !== 'deferred')
  const progress = { done: counted.reduce((n, t) => n + index(t), 0), total: counted.length * PHASES.length }
  const counts = {
    ready: tickets.filter(t => t.status === 'ready' || t.status === 'planned').length,
    needsHuman: tickets.filter(t => t.status === 'needs-human').length,
    deferred: tickets.filter(t => t.status === 'deferred').length,
  }

  const tools = Object.entries(run.agents ?? {})
    .filter(([, tool]) => tool)
    .map(([stage, tool]) => `${stage}=${tool}`)
    .join(' ')
  const isLive = liveness === 'running' || liveness === 'quiet'
  const medians = await stageMedians($, runsDir, name, now)
  return {
    runId: run.id ?? name,
    liveness,
    planOnly: run.planOnly === true,
    startedMs,
    lastChangeMs: lastChange,
    finishedMs,
    nowMs: isLive ? now : (finishedMs ?? lastChange),
    tools,
    phases,
    progress,
    counts,
    tickets,
    usage: total,
    estimateMs: isLive ? timeLeft(tickets, medians, now) : null, // a run that is not moving has no time left
    log: log.slice(-4).map(line => line.replace(/^\d{4}-\d\d-\d\dT/, '')),
  }
}

// --- the detail of one opened ticket or agent: read when it is opened, and again each refresh ---

const PROMPT_MAX_LINES = 400 // of a prompt kept in the detail; the view shows fewer unless asked
const ANSWER_MAX = 6000 // characters of an agent's answer
const FEED_MAX = 200 // feed lines kept, newest last

const withoutFront = (md: string) => md.replace(/^---\n[\s\S]*?\n---\n+/, '') // a handoff note's front matter

async function json($: EngineInterface, path: string): Promise<Record<string, any> | null> {
  try {
    const data = JSON.parse(await $.fs.read(path))
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

function finding(f: Record<string, any>, refuted: boolean): Finding {
  return {
    severity: String(f.severity ?? 'minor'),
    file: String(f.file ?? ''),
    line: typeof f.line === 'number' ? f.line : null,
    issue: String(f.issue ?? ''),
    lens: String(f.lens ?? ''),
    verified: f.verified === true,
    refuted,
  }
}

// Each agent call of a ticket, from its prompt and result files, as the run screen counts them.
function calls(id: string, entries: Map<string, Entry>, running: Set<string>): AgentCall[] {
  const out: AgentCall[] = []
  for (const [name, entry] of entries) {
    if (!name.startsWith(`${id}.`) || !name.endsWith('.prompt.md')) continue
    const label = name.slice(id.length + 1, -'.prompt.md'.length)
    const result = entries.get(`${id}.${label}.json`)
    const state: AgentCall['state'] = result ? 'done' : running.has(label) ? 'running' : 'failed'
    out.push({ label, state, startMs: entry.mtimeMs, endMs: result ? result.mtimeMs : state === 'failed' ? entry.mtimeMs : null })
  }
  return out.sort((a, b) => a.startMs - b.startMs || a.label.localeCompare(b.label))
}

async function ticketDetail($: EngineInterface, p: Parsed, row: TicketRow, now: number): Promise<TicketDetail> {
  const { dir, run, entries } = p
  const id = row.id
  const plans = [...entries.values()].filter(e => new RegExp(`^${id}\\.plan\\d*\\.json$`).test(e.name)).sort((a, b) => b.mtimeMs - a.mtimeMs)
  const planData = plans[0] ? await json($, `${dir}/${plans[0].name}`) : null
  const plan = planData ? { summary: String(planData.summary ?? ''), files: Array.isArray(planData.files) ? planData.files.map(String) : [] } : null

  const rounds: ReviewRound[] = []
  const numbers = [...entries.keys()]
    .map(name => new RegExp(`^${id}\\.round(\\d+)\\.json$`).exec(name))
    .filter((m): m is RegExpExecArray => !!m)
    .map(m => Number(m[1]))
    .sort((a, b) => a - b)
  for (const n of numbers) {
    const data = await json($, `${dir}/${id}.round${n}.json`)
    if (!data) continue
    const found = [
      ...(Array.isArray(data.findings) ? data.findings : []).map((f: Record<string, any>) => finding(f, false)),
      ...(Array.isArray(data.refuted) ? data.refuted : []).map((f: Record<string, any>) => finding(f, true)),
    ]
    const fixLabel = `fix${n + 1}`
    const fixData = entries.has(`${id}.${fixLabel}.json`) ? await json($, `${dir}/${id}.${fixLabel}.json`) : null
    rounds.push({ round: n, findings: found, ...(fixData ? { fix: { label: fixLabel, summary: String(fixData.summary ?? '') } } : {}) })
  }

  // The note in handoffs/ may be from an earlier run of the ticket: shown once this run handed off.
  const handedOff = entries.has(`${id}.handoff.json`) || entries.has(`${id}.handoff2.json`)
  const handoff = handedOff && cache.stateDir ? withoutFront(await $.fs.read(`${cache.stateDir}/handoffs/${id}.md`).catch(() => '')) : ''

  const prep = (run.prepared ?? []).find(x => x.id === id)
  const worktree = prep?.worktree ?? ''
  let diffStat = ''
  if (worktree) {
    const key = `stat:${worktree}`
    const known = cache.diffs.get(key)
    if (known && now - known.at < DIFF_EVERY_MS) diffStat = known.value
    else {
      // against where the ticket branched off its base, so a base that moved on adds nothing
      const fork = prep?.base ? await $.process.run(['git', '-C', worktree, 'merge-base', prep.base, 'HEAD']).catch(() => ({ exitCode: 1, stdout: '' })) : null
      const from = fork && fork.exitCode === 0 && fork.stdout.trim() ? fork.stdout.trim() : prep?.base || 'HEAD'
      const r = await $.process.run(['git', '-C', worktree, 'diff', '--stat', from]).catch(() => ({ exitCode: 1, stdout: '' }))
      diffStat = r.exitCode === 0 ? r.stdout.trimEnd() : ''
      cache.diffs.set(key, { at: now, value: diffStat })
    }
  }
  return {
    kind: 'ticket',
    id,
    ref: row.ref,
    name: row.name,
    plan,
    rounds,
    agents: calls(id, entries, new Set(row.running.map(a => a.label))),
    handoff: handoff.trim(),
    diffStat,
    branch: prep?.branch ?? '',
    worktree,
    base: prep?.base ?? '',
    commit: run.tickets?.[id]?.commit ?? '',
  }
}

async function agentDetail($: EngineInterface, p: Parsed, row: TicketRow, label: string): Promise<AgentDetail | null> {
  const { dir, entries, log } = p
  const id = row.id
  const promptEntry = entries.get(`${id}.${label}.prompt.md`)
  if (!promptEntry) return null
  const lines = (await $.fs.read(`${dir}/${promptEntry.name}`).catch(() => '')).split('\n')
  const resultEntry = entries.get(`${id}.${label}.json`)
  const result = resultEntry ? await json($, `${dir}/${resultEntry.name}`) : null
  const reportedUsage = (result?.usage ?? null) as (Reported & { durationMs?: number; exitCode?: number }) | null
  const running = row.running.find(a => a.label === label)

  let feedLines: FeedLine[] = []
  let tool = reportedUsage?.tool ?? running?.tool
  let model = reportedUsage?.model ?? running?.model
  const logEntry = entries.get(`${id}.${label}.log`)
  if (logEntry) {
    const head = String(await $.fs.read(`${dir}/${logEntry.name}`, { offset: 0, length: 512 }).catch(() => ''))
    tool ??= toolOf(head)
    const offset = Math.max(0, logEntry.size - LONG_TAIL_BYTES)
    const text = String(await $.fs.read(`${dir}/${logEntry.name}`, { offset, length: logEntry.size - offset }).catch(() => ''))
    const evs = events(text, offset > 0)
    feedLines = feed(tool, evs).slice(-FEED_MAX)
    model ??= parse(tool, evs).model
  }

  let answer: string | null = null
  if (result) {
    const { usage: _usage, ...rest } = result
    const textOf = JSON.stringify(rest, null, 2)
    answer = textOf.length > ANSWER_MAX ? `${textOf.slice(0, ANSWER_MAX)}\n…` : textOf
  }
  const failedLine = log.map(line => /^\S+ (\S+) (\S+) failed: (.*)$/.exec(line)).find(m => m && m[1] === row.ref && m[2] === label)
  const state: AgentCall['state'] = result ? 'done' : running ? 'running' : 'failed'
  const tokensUsed = reportedUsage ? tokensOf(reportedUsage) : 0
  return {
    kind: 'agent',
    id,
    ref: row.ref,
    label,
    state,
    startMs: promptEntry.mtimeMs,
    endMs: resultEntry ? resultEntry.mtimeMs : state === 'failed' ? promptEntry.mtimeMs : null,
    ...(tool ? { tool } : {}),
    ...(model ? { model } : {}),
    prompt: lines.slice(0, PROMPT_MAX_LINES).join('\n'),
    promptLines: lines.length,
    feed: feedLines,
    answer,
    usage: reportedUsage
      ? {
          ...(tokensUsed ? { tokens: tokensUsed } : {}),
          ...(typeof reportedUsage.costUsd === 'number' ? { costUsd: reportedUsage.costUsd } : {}),
          ...(typeof reportedUsage.durationMs === 'number' ? { durationMs: reportedUsage.durationMs } : {}),
          ...(typeof reportedUsage.exitCode === 'number' ? { exitCode: reportedUsage.exitCode } : {}),
        }
      : null,
    ...(failedLine?.[3] ? { reason: failedLine[3] } : {}),
  }
}

// The detail last read, and what it was read from: read again only when one of its files changed,
// the ticket moved on, or (for a ticket) its diff is due. Each refresh while it shows asks.
let lastDetail: { sig: string; at: number; detail: Detail | null } | null = null

// The detail of what the person opened, in the run shown: null when it is not in that run.
export async function loadDetail($: EngineInterface, item: NavItem, s: Snapshot): Promise<Detail | null> {
  const p = [...cache.parsed.values()].find(x => (x.run.id ?? x.dir.slice(x.dir.lastIndexOf('/') + 1)) === s.runId)
  const row = s.tickets.find(t => t.id === item.id)
  if (!p || !row) return null
  const prefix = item.kind === 'ticket' ? `${item.id}.` : `${item.id}.${item.label}.`
  const files = [...p.entries.values()].filter(e => e.name.startsWith(prefix)).map(e => `${e.name}:${e.size}:${e.mtimeMs}`).sort()
  const sig = [p.dir, JSON.stringify(item), row.stage, row.status, row.running.map(a => a.label).join(','), ...files].join('|')
  const now = await $.clock.now()
  const isDiffDue = item.kind === 'ticket' && now - (lastDetail?.at ?? 0) >= DIFF_EVERY_MS
  if (lastDetail && lastDetail.sig === sig && !isDiffDue) return lastDetail.detail
  const detail = item.kind === 'ticket' ? await ticketDetail($, p, row, now) : await agentDetail($, p, row, item.label)
  lastDetail = { sig, at: now, detail }
  return detail
}

// --- the factory screens: the board, past runs and what is ready to ship. Slow, and cached. ---

const COLUMNS: BoardColumn[] = ['Ready', 'Blocked', 'In a run', 'Needs you', 'Ready to ship']
const NOT_OPEN = new Set(['ready', 'deferred', 'stopped', 'planned', 'needs-human'])

async function agentloop($: EngineInterface, args: string[]) {
  const cwd = await $.session.root()
  return $.process.run(['python3', `${$.plugin.root}/scripts/agentloop.py`, ...args], { cwd }).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }))
}

function parsed(stdout: string): any {
  const start = stdout.indexOf(stdout.trimStart().startsWith('[') ? '[' : '{')
  try {
    return JSON.parse(start >= 0 ? stdout.slice(start) : stdout)
  } catch {
    return null
  }
}

function commitLine(body: string): string {
  const m = /^## Commit message\n([\s\S]*?)(?=\n## |$)/m.exec(body)
  return (m?.[1] ?? '').trim().split('\n').find(line => line.trim())?.trim() ?? ''
}

// The board, the past runs and the ready tickets. The CLI is the source for the board and the
// handoffs; the run folders are the source for past runs. A failure of one leaves that part empty.
export async function loadFactory($: EngineInterface, s: Snapshot | null): Promise<Factory | null> {
  if (cache.stateDir === undefined) cache.stateDir = await findStateDir($)
  if (!cache.stateDir) return null
  const now = await $.clock.now()
  const [ticketsRun, notesRun, stackRun] = await Promise.all([
    agentloop($, ['tickets', '--all']),
    agentloop($, ['handoffs']),
    agentloop($, ['stack', 'plan']),
  ])
  const cliTickets: { id?: string; ref?: string; name?: string; status?: string; reason?: string }[] =
    ticketsRun.exitCode === 0 && Array.isArray(parsed(ticketsRun.stdout)) ? parsed(ticketsRun.stdout) : []
  const notes: { id?: string; status?: string; title?: string; risk?: string; pr?: string; body?: string; ref?: string }[] =
    notesRun.exitCode === 0 && Array.isArray(parsed(notesRun.stdout)) ? parsed(notesRun.stdout) : []
  const stackData = stackRun.exitCode === 0 ? parsed(stackRun.stdout) : null
  const stacks: { tickets?: { id?: string }[] }[] = Array.isArray(stackData?.stacks) ? stackData.stacks : []
  const orderOf = new Map<string, { index: number; total: number }>()
  for (const stack of stacks) {
    const members = stack.tickets ?? []
    members.forEach((t, i) => {
      if (t.id) orderOf.set(String(t.id), { index: i + 1, total: members.length })
    })
  }

  const byId = new Map<string, BoardCard>()
  for (const t of cliTickets) {
    const id = String(t.id ?? '')
    if (!id) continue
    let column: BoardColumn = 'Ready'
    if (t.status === 'blocked') column = 'Blocked'
    else if (t.status === 'in-flight') column = 'In a run'
    else if (t.status !== 'ready') continue
    byId.set(id, { id, ref: t.ref || `#${id}`, name: t.name || '', column, reason: t.reason || '' })
  }
  for (const n of notes) {
    const id = String(n.id ?? '')
    if (!id) continue
    const prev = byId.get(id)
    if (n.status === 'needs-human') byId.set(id, { id, ref: prev?.ref || `#${id}`, name: n.title || prev?.name || '', column: 'Needs you', reason: prev?.reason || '' })
    else if (n.status === 'ready') byId.set(id, { id, ref: prev?.ref || `#${id}`, name: n.title || prev?.name || '', column: 'Ready to ship', reason: '' })
  }
  for (const t of s?.tickets ?? []) {
    if (t.phase === 'Done' || NOT_OPEN.has(t.status)) continue
    byId.set(t.id, { id: t.id, ref: t.ref, name: t.name, column: 'In a run', reason: t.why })
  }
  const board = [...byId.values()].sort((a, b) => COLUMNS.indexOf(a.column) - COLUMNS.indexOf(b.column) || a.ref.localeCompare(b.ref, undefined, { numeric: true }))

  const past: PastRun[] = []
  const runsDir = `${cache.stateDir}/runs`
  if (await $.fs.exists(runsDir)) {
    for (const entry of await $.fs.list(runsDir)) {
      if (entry.kind !== 'dir') continue
      let run: RunJson
      try {
        run = JSON.parse(await $.fs.read(`${runsDir}/${entry.name}/run.json`))
      } catch {
        continue
      }
      const tickets = Object.values(run.tickets ?? {})
      const startedMs = Date.parse(run.started ?? run.created ?? '') || entry.mtimeMs
      const finishedMs = run.finished ? Date.parse(run.finished) || null : null
      const files = await $.fs.list(`${runsDir}/${entry.name}`).catch(() => [])
      const beat = files.find(f => f.name === 'heartbeat.json')
      let cost: number | null = null
      for (const file of files) {
        if (!isResult(file.name)) continue
        try {
          const data = JSON.parse(await $.fs.read(`${runsDir}/${entry.name}/${file.name}`))
          if (typeof data?.usage?.costUsd === 'number') cost = (cost ?? 0) + data.usage.costUsd
        } catch {
          /* a result caught mid-write */
        }
      }
      const outcome = run.finished ? 'finished' : !beat || now - beat.mtimeMs > STALE_MS ? 'stopped' : 'running'
      past.push({
        id: run.id ?? entry.name,
        outcome,
        startedMs,
        durationMs: Math.max(0, (finishedMs ?? now) - startedMs),
        costUsd: cost,
        tickets: tickets.length,
        ready: tickets.filter(t => t.status === 'ready' || t.status === 'planned').length,
        needsYou: tickets.filter(t => t.status === 'needs-human').length,
      })
    }
  }
  past.sort((a, b) => b.startedMs - a.startedMs)

  const ship: ShipCard[] = notes.flatMap(n => {
    if (n.status !== 'ready' && n.status !== 'shipped') return []
    const id = String(n.id ?? '')
    if (!id) return []
    const where = orderOf.get(id)
    const card = byId.get(id)
    return [{ id, ref: card?.ref || `#${id}`, title: n.title || card?.name || '', commit: commitLine(n.body || ''), risk: n.risk || 'normal', stack: where ? `${where.index} of ${where.total}` : '', pr: n.pr || '', status: n.status }]
  })
  return { board, runs: past, ship, at: now }
}
