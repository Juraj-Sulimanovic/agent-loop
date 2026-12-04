import type { EngineInterface } from 'claude-code'

import type { Liveness, Phase, PhaseCount, RunningAgent, Snapshot, Step, TicketRow, Usage } from '../types'

import { events, parse, toolOf, windowOf } from './activity'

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
  pid?: number
  agents?: Record<string, string | null>
  prepared?: { id: string; ref?: string; worktree?: string }[]
  tickets?: Record<string, { ref?: string; name?: string; stage?: string; status?: string; rounds?: number; risk?: string; why?: string }>
}

type Entry = { name: string; size: number; mtimeMs: number }

// What a refresh can reuse while the run folder has not changed.
type Parsed = { dir: string; sig: string; run: RunJson; entries: Map<string, Entry>; log: string[] }

const cache: {
  stateDir?: string | null
  newest?: { name: string; mtimeMs: number; at: number }
  parsed?: Parsed
  diffs: Map<string, { at: number; value: string }>
  results: Map<string, { mtimeMs: number; summary: string }> // finished plan and review-round files, summed up
  usage: Map<string, { mtimeMs: number; usage: Reported | null }> // what each finished agent reported
  tools: Map<string, string | undefined> // each agent log's tool, from its header
  tails: Map<string, { size: number; activity: Omit<RunningAgent, 'label' | 'startMs'> }>
} = { diffs: new Map(), results: new Map(), usage: new Map(), tools: new Map(), tails: new Map() }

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
  cache.parsed = undefined
  cache.diffs.clear()
  cache.results.clear()
  cache.usage.clear()
  cache.tools.clear()
  cache.tails.clear()
}

// An agent result file: <ticket>.<label>.json, not a round, checks or the run's own files.
const isResult = (name: string) => /^[^.]+\.[^.]+\.json$/.test(name) && !/\.(round\d+|checks)\.json$/.test(name)

async function reported($: EngineInterface, dir: string, entry: Entry): Promise<Reported | null> {
  const known = cache.usage.get(entry.name)
  if (known && known.mtimeMs === entry.mtimeMs) return known.usage
  let usage: Reported | null = null
  try {
    const u = JSON.parse(await $.fs.read(`${dir}/${entry.name}`))?.usage
    if (u && typeof u === 'object') usage = u
  } catch {
    usage = null
  }
  cache.usage.set(entry.name, { mtimeMs: entry.mtimeMs, usage })
  return usage
}

// What a running agent is doing: its log's tool (from the header, read once) and the tail's events.
// Only the tail is read, and again only when the log has grown.
async function activity($: EngineInterface, dir: string, entry: Entry, learned: Map<string, number>) {
  const known = cache.tails.get(entry.name)
  if (known && known.size === entry.size) return known.activity
  if (cache.tools.get(entry.name) === undefined) {
    // read again until the header is there: a log just created may still be empty
    const head = await $.fs.read(`${dir}/${entry.name}`, { offset: 0, length: 512 }).catch(() => '')
    cache.tools.set(entry.name, toolOf(String(head)))
  }
  const tool = cache.tools.get(entry.name)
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
  cache.tails.set(entry.name, { size: entry.size, activity: result })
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
  const known = cache.results.get(entry.name)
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
  cache.results.set(entry.name, { mtimeMs: entry.mtimeMs, summary })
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
  if (stage === 'done' || stage === 'planned') return 'Done'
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
  if (cache.parsed?.dir === dir && cache.parsed.sig === sig) return { ...cache.parsed, entries } // only the heartbeat moved
  let run: RunJson
  try {
    run = JSON.parse(await $.fs.read(`${dir}/run.json`))
  } catch {
    return cache.parsed?.dir === dir ? cache.parsed : null // caught mid-write on an old runner; the next refresh reads it
  }
  const log = (await $.fs.read(`${dir}/log.txt`).catch(() => '')).split('\n').filter(Boolean)
  cache.parsed = { dir, sig, run, entries, log }
  return cache.parsed
}

async function pidAlive($: EngineInterface, pid: number | undefined): Promise<boolean> {
  if (!pid) return false
  const r = await $.process.run(['kill', '-0', String(pid)]).catch(() => ({ exitCode: 1 }))
  return r.exitCode === 0
}

export async function load($: EngineInterface): Promise<Snapshot | null> {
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
  if (!newest) return null
  const dir = `${runsDir}/${newest.name}`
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
  return {
    runId: run.id ?? newest.name,
    liveness,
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
    log: log.slice(-4).map(line => line.replace(/^\d{4}-\d\d-\d\dT/, '')),
  }
}
