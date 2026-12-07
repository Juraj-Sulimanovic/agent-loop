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
  NavItem,
  PastRun,
  ReviewRound,
  ShipCard,
  Snapshot,
  TicketDetail,
  TicketRow,
} from '../types'

import { events, feed, parse, toolOf } from './activity'

// The run reader. What a run means comes from the run model (scripts/runmodel.py), never from here:
// the runner keeps <state>/runs/<id>/snapshot.json up to date, and `supersprint.py snapshot <id>`
// prints the same, brought up to now, or built when the file is missing or of a shape this panel
// does not know. Each tick costs one stat of the file, and one read when it changed.
//
// The drill-down and the factory screens still read the run folder: run.json, log.txt, and per agent
// call <ticket>.<label>.prompt.md when it starts, <ticket>.<label>.log while it runs and
// <ticket>.<label>.json when it finishes.

// The snapshot shape this panel reads (runmodel.SHAPE). Any other is declined, never misread.
export const SHAPE = 'run-snapshot-1'
const SNAPSHOT_FILE = 'snapshot.json'
// The runner's own numbers (scripts/runner.py: HEARTBEAT_SECONDS, STALE_BEATS).
const STALE_MS = 3 * 5 * 1000
const ASK_EVERY_MS = 5000 // how often to ask the CLI about a run whose file the panel cannot use
const PICK_EVERY_MS = 5000 // how often to look for a newer run than the one shown
const DIFF_EVERY_MS = 10 * 1000
const LONG_TAIL_BYTES = 512 * 1024 // of an open agent's log: its feed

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

// What a refresh can reuse while the run folder has not changed: for the drill-down.
type Parsed = { dir: string; sig: string; run: RunJson; entries: Map<string, Entry>; log: string[] }

// What the panel knows of one run's snapshot.
type Known = {
  sig?: string | null // mtime and size of the snapshot file last read; null: no file
  file: Snapshot | null // the file, when it parsed and has a known shape
  good: Snapshot | null // the last snapshot shown: what a declined answer falls back to
  asked?: { at: number; sig: string | null; snap: Snapshot | null } // the CLI's last answer, and for which file
}

const cache: {
  stateDir?: string | null
  newest?: { name: string; mtimeMs: number; at: number }
  snaps: Map<string, Known> // by run folder: the newest run and the one the pane shows, the last used last
  runs: Map<string, string> // run id -> run folder, for the drill-down
  parsed: Map<string, Parsed> // by run folder, the same two
  diffs: Map<string, { at: number; value: string }>
} = { snaps: new Map(), runs: new Map(), parsed: new Map(), diffs: new Map() }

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
  cache.snaps.clear()
  cache.runs.clear()
  cache.parsed.clear()
  cache.diffs.clear()
  lastDetail = null
}

// An agent result file: <ticket>.<label>.json, not a round, checks or the run's own files.
const isResult = (name: string) => /^[^.]+\.[^.]+\.json$/.test(name) && !/\.(round\d+|checks)\.json$/.test(name)

const parent = (dir: string) => dir.replace(/\/[^/]+\/?$/, '') || '/'

// The state folder's name, newest first: agent-loop is the plugin's name before 0.12.0, and a project
// set up then keeps its folder. supersprint.py's state_dir looks in the same order.
const STATE_NAMES = ['supersprint', 'agent-loop']

async function stateDirIn($: EngineInterface, dir: string, hidden: boolean): Promise<string | null> {
  for (const name of STATE_NAMES) {
    const d = `${dir}/${hidden ? '.' : ''}${name}`
    if (await $.fs.exists(`${d}/config.json`)) return d
  }
  return null
}

async function findStateDir($: EngineInterface): Promise<string | null> {
  const root: string = await $.session.root()
  for (let dir = root; ; dir = parent(dir)) {
    const found = await stateDirIn($, dir, true)
    if (found) return found
    if (dir === '/' || dir === parent(dir)) break
  }
  const git = await $.process.run(['git', '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  const common = git.exitCode === 0 ? git.stdout.trim() : ''
  return common ? stateDirIn($, common, false) : null
}

async function readParsed($: EngineInterface, dir: string): Promise<Parsed | null> {
  const listing = await $.fs.list(dir)
  const sig = listing
    .filter(e => e.kind === 'file' && e.name !== 'heartbeat.json' && e.name !== SNAPSHOT_FILE)
    .map(e => `${e.name}:${e.size}:${e.mtimeMs}`)
    .sort()
    .join('|')
  const entries = new Map(listing.filter(e => e.kind === 'file').map(e => [e.name, { name: e.name, size: e.size, mtimeMs: e.mtimeMs }]))
  const known = cache.parsed.get(dir)
  if (known && known.sig === sig) return keep(cache.parsed, dir, { ...known, entries }) // only the heartbeat or the snapshot moved
  let run: RunJson
  try {
    run = JSON.parse(await $.fs.read(`${dir}/run.json`))
  } catch {
    return known ? keep(cache.parsed, dir, known) : null // caught mid-write on an old runner; the next refresh reads it
  }
  const log = (await $.fs.read(`${dir}/log.txt`).catch(() => '')).split('\n').filter(Boolean)
  return keep(cache.parsed, dir, { dir, sig, run, entries, log })
}

// Two runs are read on each refresh at most: the newest, and a past one the pane shows. Keep the
// two used last; an older one is read again if it is opened again.
const KEPT = 2
function keep<T>(map: Map<string, T>, dir: string, value: T): T {
  map.delete(dir)
  map.set(dir, value)
  for (const key of map.keys()) {
    if (map.size <= KEPT) break
    map.delete(key)
  }
  return value
}

async function pidAlive($: EngineInterface, pid: number | undefined): Promise<boolean> {
  if (!pid) return false
  const r = await $.process.run(['kill', '-0', String(pid)]).catch(() => ({ exitCode: 1 }))
  return r.exitCode === 0
}

const isLive = (s: Snapshot) => s.liveness === 'running' || s.liveness === 'quiet'

// A snapshot of the shape this panel knows; anything else (another shape, a damaged answer) is not one.
function ofShape(data: unknown): Snapshot | null {
  const s = data as Snapshot | null
  return s && typeof s === 'object' && s.shape === SHAPE && typeof s.runId === 'string' && Array.isArray(s.tickets) ? s : null
}

// The CLI's snapshot of a run: asked again when the file changed, and otherwise at most every few
// seconds while its answer is live. A finished or stopped answer holds until the file changes.
async function ask($: EngineInterface, k: Known, name: string, sig: string | null, now: number): Promise<Snapshot | null> {
  const a = k.asked
  if (a && a.sig === sig && ((a.snap && !isLive(a.snap)) || now - a.at < ASK_EVERY_MS)) return a.snap
  const r = await supersprint($, ['snapshot', name])
  const snap = r.exitCode === 0 ? ofShape(parsed(r.stdout)) : null
  k.asked = { at: now, sig, snap }
  return snap
}

// The file of a runner that died, when the CLI cannot say more: stopped, in the run model's words.
// Its agents never answered, so none of them still runs.
function stoppedFrom(s: Snapshot): Snapshot {
  const { quietMinutes: _quiet, ...rest } = s
  return {
    ...rest,
    liveness: 'stopped',
    nowMs: s.lastChangeMs,
    estimateMs: null,
    livenessLabel: `stopped · resume: supersprint.py run --resume ${s.runId} --detach`,
    tickets: s.tickets.map(t => (t.running.length ? { ...t, running: [] } : t)),
  }
}

// One run's snapshot: the runner's file while it is fresh or its runner is alive; the CLI's answer
// when there is no usable file, or the runner is gone. A shape the panel does not know is declined:
// the last good snapshot of the run stays, or none.
async function snapshotOf($: EngineInterface, dir: string, name: string, now: number): Promise<Snapshot | null> {
  const k = keep(cache.snaps, dir, cache.snaps.get(dir) ?? { file: null, good: null })
  const st = await $.fs.stat(`${dir}/${SNAPSHOT_FILE}`).catch(() => null)
  const sig = st ? `${st.mtimeMs}:${st.size}` : null
  if (sig !== k.sig) {
    let damaged = false
    if (!st) k.file = null
    else {
      try {
        k.file = ofShape(JSON.parse(await $.fs.read(`${dir}/${SNAPSHOT_FILE}`)))
      } catch {
        // Caught mid-write, which the runner's rename should prevent: keep the last one, and read
        // it again next tick. With none yet, the CLI is asked below.
        damaged = true
      }
    }
    if (damaged && k.file) return k.file
    if (!damaged) k.sig = sig
  }
  let snap = k.file
  if (!snap) snap = await ask($, k, name, sig, now)
  else if (isLive(snap) && now - snap.writtenAtMs > STALE_MS && now - snap.startedMs > STALE_MS) {
    // Nobody has written the file for a while: the runner may be gone, by the same rule as `status`.
    // A run just started may have no pid yet: not stopped. Once the CLI said a file is over, it stays so.
    const over = k.asked?.sig === sig && k.asked.snap && !isLive(k.asked.snap) ? k.asked.snap : null
    if (over) snap = over
    else if (!(await pidAlive($, snap.pid))) snap = (await ask($, k, name, sig, now)) ?? stoppedFrom(snap)
  }
  if (snap) k.good = snap
  return snap ?? k.good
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
  const name = viewRun || cache.newest?.name
  if (!name) return null
  const dir = `${runsDir}/${name}`
  const snap = await snapshotOf($, dir, name, now)
  if (!snap) return null
  cache.runs.set(snap.runId, dir)
  // A live run's clock moves every second between the runner's writes, so elapsed times keep
  // counting. Its liveness and wording stay the file's: the runner writes again at least every 10 s.
  return isLive(snap) ? { ...snap, nowMs: now } : snap
}

const dirOf = (runId: string) => cache.runs.get(runId) ?? `${cache.stateDir}/runs/${runId}`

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
  const p = await readParsed($, dirOf(s.runId)).catch(() => null)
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

async function supersprint($: EngineInterface, args: string[]) {
  const cwd = await $.session.root()
  return $.process.run(['python3', `${$.plugin.root}/scripts/supersprint.py`, ...args], { cwd }).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }))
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
    supersprint($, ['tickets', '--all']),
    supersprint($, ['handoffs']),
    supersprint($, ['stack', 'plan']),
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
