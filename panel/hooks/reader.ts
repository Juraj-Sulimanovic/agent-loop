import type { EngineInterface } from 'claude-code'

import type { Detail, Factory, NavItem, Snapshot } from '../types'

// The run reader. What a run means comes from the run model (scripts/runmodel.py), never from here:
// the runner keeps <state>/runs/<id>/snapshot.json up to date, and `supersprint.py snapshot <id>`
// prints the same, brought up to now, or built when the file is missing or of a shape this panel
// does not know. Each tick costs one stat of the file, and one read when it changed.
//
// The panel reads no other file of a run. The drill-down asks `supersprint.py detail <run> <ticket>
// [agent]`, and the Board, Runs and Ship screens ask `supersprint.py factory`. The only other look at
// the runs folder is which run is newest: the run.json written last, by the run model's rule.

// The snapshot shape this panel reads (runmodel.SHAPE). Any other is declined, never misread.
export const SHAPE = 'run-snapshot-1'
const SNAPSHOT_FILE = 'snapshot.json'
// The runner's own numbers (scripts/runner.py: HEARTBEAT_SECONDS, STALE_BEATS).
const STALE_MS = 3 * 5 * 1000
const ASK_EVERY_MS = 5000 // how often to ask the CLI about a run whose file the panel cannot use
const PICK_EVERY_MS = 5000 // how often to look for a newer run than the one shown
const DIFF_EVERY_MS = 10 * 1000 // how often an open ticket of a live run is asked again, for its diff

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
  names: Map<string, string> // run id -> run folder name: what `detail` is asked about
} = { snaps: new Map(), names: new Map() }

export function forget() {
  cache.stateDir = undefined
  cache.newest = undefined
  cache.snaps.clear()
  cache.names.clear()
  lastDetail = null
}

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

  // The newest run: the run.json written last (runmodel.runs). Looked up again every few seconds,
  // not every tick.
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
  cache.names.set(snap.runId, name)
  // A live run's clock moves every second between the runner's writes, so elapsed times keep
  // counting. Its liveness and wording stay the file's: the runner writes again at least every 10 s.
  return isLive(snap) ? { ...snap, nowMs: now } : snap
}

// --- the CLI --------------------------------------------------------------------------------------

// Each call gets the engine's default time (30 s) unless it names its own.
async function supersprint($: EngineInterface, args: string[], timeoutMs?: number) {
  const cwd = await $.session.root()
  return $.process.run(['python3', `${$.plugin.root}/scripts/supersprint.py`, ...args], { cwd, ...(timeoutMs ? { timeoutMs } : {}) }).catch(() => ({ exitCode: 1, stdout: '', stderr: '' }))
}

function parsed(stdout: string): any {
  const start = stdout.indexOf(stdout.trimStart().startsWith('[') ? '[' : '{')
  try {
    return JSON.parse(start >= 0 ? stdout.slice(start) : stdout)
  } catch {
    return null
  }
}

// --- the detail of one opened ticket or agent: asked when it opens, and again while it shows ------

// The detail last asked for, and what it was asked on: asked again only when the run wrote something
// (run.json, log.txt, an agent's log: its lastChangeMs), the ticket moved on, or, for a ticket of a
// live run, its diff is due. A finished run is asked once. A failed ask is tried again at most every
// few seconds, so a broken CLI does not start a process each tick.
let lastDetail: { key: string; item: string; at: number; ok: boolean; detail: Detail | null } | null = null

// An answer about what was asked, without the parts the panel does not show (the full diff, the PR).
function detailOf(data: any, item: NavItem): Detail | null {
  if (!data || typeof data !== 'object' || data.kind !== item.kind || data.id !== item.id) return null
  if (item.kind === 'agent' && data.label !== item.label) return null
  const { diff: _diff, pr: _pr, ...rest } = data
  return rest as Detail
}

// The detail of what the person opened, in the run shown: null when it is not in that run. A failed
// or declined answer keeps the last good one of the same item.
export async function detail($: EngineInterface, item: NavItem, s: Snapshot): Promise<Detail | null> {
  const row = s.tickets.find(t => t.id === item.id)
  const run = cache.names.get(s.runId)
  if (!row || !run) return null
  const what = JSON.stringify([run, item])
  const key = JSON.stringify([run, item, row.stage, row.status, row.running.map(a => a.label), s.lastChangeMs])
  const now = await $.clock.now()
  const known = lastDetail?.item === what ? lastDetail : null
  const isDiffDue = item.kind === 'ticket' && isLive(s) && known !== null && now - known.at >= DIFF_EVERY_MS
  if (known && known.key === key && !isDiffDue && (known.ok || now - known.at < ASK_EVERY_MS)) return known.detail
  const r = await supersprint($, ['detail', run, item.id, ...(item.kind === 'agent' ? [item.label] : [])])
  const answer = r.exitCode === 0 ? detailOf(parsed(r.stdout), item) : null
  const next = answer ?? known?.detail ?? null
  lastDetail = { key, item: what, at: now, ok: answer !== null, detail: next }
  return next
}

// --- the factory screens: the board, past runs and what is ready to ship. Slow, and cached. -------

// `factory` gives each of its CLI parts 30 s (FACTORY_PART_TIMEOUT), runs them side by side and then
// reads every past run. The panel waits clearly longer, so a slow part only empties its own section
// (the command names it in `errors`) instead of the whole answer being lost.
const FACTORY_TIMEOUT_MS = 90_000

// `supersprint.py factory`: null when it fails or answers something else, so the last one stays.
export async function factory($: EngineInterface): Promise<Factory | null> {
  const r = await supersprint($, ['factory'], FACTORY_TIMEOUT_MS)
  const f = r.exitCode === 0 ? parsed(r.stdout) : null
  if (!f || typeof f !== 'object' || !Array.isArray(f.board) || !Array.isArray(f.runs) || !Array.isArray(f.ship)) return null
  return { board: f.board, runs: f.runs, ship: f.ship, at: typeof f.at === 'number' ? f.at : await $.clock.now() }
}
