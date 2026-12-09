import { expect, mock, test } from 'claude-code/testing'

import type { Snapshot } from '../types'

import { GOLDEN } from './goldens.test-data'
import { EMPTY, escaped, opened } from './nav'
import { phaseMark } from './views'

const PANE = {
  plugin: 'supersprint',
  component: 'Pane',
  requestId: 'supersprint',
  props: {
    title: 'supersprint',
    isFocused: false,
    bodyColumns: 160,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const BAND = (maxRows: number) => ({
  plugin: 'supersprint',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows, bodyColumns: 160, scroll: { offset: 0, bodyRows: maxRows }, view: {} },
}) as const

// The state folder the fake project has; a test can move it, as an agent-loop project set up before 0.12.0.
let STATE = ''
let RUN = ''
const RUN_ID = '20261027-113232'
function stateAt(dir: string) {
  STATE = dir
  RUN = `${dir}/runs/${RUN_ID}`
}
stateAt('/repo/.git/supersprint')
// The goldens are written in UTC; so is every time here.
const at = (hms: string) => Date.parse(`2026-10-27T${hms}Z`)
const START = GOLDEN['mid-build']!.nowMs // 11:40:00

// A golden snapshot (tests/golden/snapshot), as the run model writes it: a copy a test may change.
const golden = (name: string): Snapshot => JSON.parse(JSON.stringify(GOLDEN[name]))
const tk = (s: Snapshot, id: string) => s.tickets.find(t => t.id === id)!

// The run the tests watch is the run model's snapshot file. The raw run folder below is what the
// drill-down and the factory screens still read; it is the same run mid-build: #824 has two
// reviewers running, #825 is ready, #826 was deferred and #827 waits for #824.
type Fixture = {
  now: number
  snap: Snapshot | null // <run>/snapshot.json; null: no file
  snapMtime: number
  snapText?: string // what a read of the file gives instead, when set: a damaged file
  tickets: Record<string, object>
  finished: string | null
  files: Record<string, number> // run folder file -> mtime
  log: string[]
  beatAgeMs: number | null // how old heartbeat.json is; null: none
  pidAlive: boolean
  contents: Record<string, string> // result files the panel reads
  others: Record<string, string> // files outside the run folder, by absolute path
  stat: string // what git diff --stat prints for a worktree
  hasRun: boolean // the run folder exists yet
  cli: Record<string, { stdout: string; exitCode?: number; stderr?: string }> // supersprint.py args -> answer
  history: { id: string; started: string; finished: string | null; mtimeMs: number; files: { name: string; mtimeMs: number; body?: string }[]; snap?: Snapshot }[]
}

function fixture(): Fixture {
  return {
    now: START,
    snap: golden('mid-build'),
    snapMtime: START,
    finished: null,
    tickets: {
      '824': { ref: '#824', name: 'Show runs without reading their payload', stage: 'review-spec', rounds: 1, risk: 'high' },
      '825': { ref: '#825', name: 'Filter runs', stage: 'done', status: 'ready' },
      '826': { ref: '#826', name: 'Export runs', stage: 'done', status: 'deferred', why: 'overlaps #824 on runs.ts' },
      '827': { ref: '#827', name: 'Archive runs', stage: 'waiting', why: 'waits for #824' },
    },
    files: {
      '824.plan.prompt.md': at('11:32:32'),
      '824.plan.json': at('11:33:40'),
      '824.implement.prompt.md': at('11:33:41'),
      '824.implement.json': at('11:38:00'),
      '824.review-spec.prompt.md': at('11:39:58'),
      '824.review-correctness.prompt.md': at('11:39:58'),
      '824.review-standards.prompt.md': at('11:39:58'),
      '824.review-standards.json': at('11:39:59'),
      '825.implement.prompt.md': at('11:33:41'),
      '825.implement.json': at('11:36:00'),
      'run.json': at('11:39:58'),
      'log.txt': at('11:39:58'),
    },
    log: [
      '2026-10-27T11:32:32 run 20261027-113232: 4 ticket(s)',
      '2026-10-27T11:33:40 #827: waits for #824',
      '2026-10-27T11:39:58 #824 review-spec (codex)',
      '2026-10-27T11:39:58 #824 review-correctness (codex)',
    ],
    beatAgeMs: 2000,
    pidAlive: true,
    contents: { '824.plan.json': JSON.stringify({ files: ['runs.ts', 'api.ts', 'runs.test.ts'] }) },
    others: {},
    stat: '',
    hasRun: true,
    cli: {},
    history: [],
  }
}

let fx = fixture()

// The runner writes the snapshot again: a new file, a new mtime.
function write(s: Snapshot) {
  fx.snap = s
  fx.snapMtime += 1000
}

// The CLI's `snapshot <run>` answers with this snapshot.
const answers = (s: Snapshot | object, run = RUN_ID) => {
  fx.cli[`snapshot ${run}`] = { stdout: `${JSON.stringify(s, null, 2)}\n` }
}

function runJson() {
  return JSON.stringify({
    id: RUN_ID,
    started: '2026-10-27T11:32:32',
    finished: fx.finished,
    pid: 4242,
    agents: { default: 'claude', review: 'codex' },
    prepared: ['824', '825', '826', '827'].map(id => ({ id, worktree: `/w/${id}`, branch: `feat/${id}`, base: 'origin/main' })),
    tickets: fx.tickets,
  })
}

const sizeOf = (name: string) => (name === 'run.json' ? runJson().length : (fx.contents[name] ?? 'x').length)
const entry = (name: string, mtimeMs: number, kind = 'file') => ({ name, kind, size: sizeOf(name), mtimeMs, isLink: false })
const fileStat = (body: string, mtimeMs: number) => ({ value: { kind: 'file', size: body.length, mtimeMs, isLink: false } })
let reads: { name: string; offset?: number; length?: number }[] = [] // what the panel read of the run folder
let snapStats = 0 // stats of the run's snapshot.json
let snapReads = 0 // reads of it
let copied: string[] = [] // what the panel put on the clipboard
let diffs: string[] = [] // what each git diff --stat compared against
let opens = 0 // how often the panel opened its pane
let cli: string[][] = [] // supersprint.py argv the panel ran
let notes: string[] = [] // notifications it raised
let prompts: string[] = [] // prompts it handed to Claude
let commands: string[] = [] // slash commands it ran, as typed
const asked = () => cli.filter(a => a[0] === 'snapshot').length

// Returns the mocked clock: advancing it fires the panel's refresh timer.
function project(on: any) {
  const clock = mock.clock(on, { now: fx.now })
  on('session.root', () => ({ value: '/repo' }))
  on('process.run', (_: unknown, e: any) => {
    const argv: string[] = e.argv
    if (argv[0] === 'kill') return { value: { exitCode: fx.pidAlive ? 0 : 1, stdout: '', stderr: '' } }
    const script = argv.findIndex((a: string) => String(a).endsWith('supersprint.py'))
    if (script >= 0) {
      const args = argv.slice(script + 1)
      cli.push(args)
      const hit = fx.cli[args.join(' ')]
      if (hit) return { value: { exitCode: hit.exitCode ?? 0, stdout: hit.stdout, stderr: hit.stderr ?? '' } }
      const sub = args[0]
      if (sub === 'stack') return { value: { exitCode: 1, stdout: '', stderr: 'no ready tickets' } }
      if (sub === 'snapshot') return { value: { exitCode: 1, stdout: '', stderr: 'No runs yet.' } }
      const stdout = sub === 'findings' ? 'No finding recurred across the last 0 run(s).\n' : sub === 'tickets' || sub === 'handoffs' ? '[]\n' : '{}\n'
      return { value: { exitCode: 0, stdout, stderr: '' } }
    }
    if (argv.includes('merge-base')) return { value: { exitCode: 0, stdout: 'f0rk000\n', stderr: '' } }
    if (argv.includes('--stat')) {
      diffs.push(argv[argv.length - 1] as string)
      return { value: { exitCode: 0, stdout: fx.stat, stderr: '' } }
    }
    return { value: { exitCode: 0, stdout: '/repo/.git\n', stderr: '' } }
  })
  on('command.register', () => ({ value: { command: 'supersprint-panel' } }))
  on('ui.open', () => {
    opens++
    return { value: { isPlaced: true } }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.copy', (_: unknown, e: any) => {
    copied.push(e.text)
    return { value: { isCopied: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notify', (_: unknown, e: any) => {
    notes.push(e.text)
    return { value: { isSent: true, channel: 'test' } }
  })
  on('prompt.submit', (_: unknown, e: any) => {
    const text = typeof e?.text === 'string' ? e.text : ''
    prompts.push(text || Object.keys(e ?? {}).join(','))
    return { text: text || 'submitted' }
  })
  on('command.run', (_: unknown, e: any) => {
    commands.push(`/${e.command}${e.args ? ` ${e.args}` : ''}`)
    return { text: '' }
  })
  on('fs.exists', (_: unknown, e: any) => ({ value: e.path === `${STATE}/config.json` || e.path === `${STATE}/runs` }))
  on('fs.list', (_: unknown, e: any) => {
    if (e.path === `${STATE}/runs`) {
      const runs = fx.hasRun ? [entry(RUN_ID, START, 'dir')] : []
      for (const h of fx.history) runs.push(entry(h.id, h.mtimeMs, 'dir'))
      return { value: runs }
    }
    const past = fx.history.find(h => e.path === `${STATE}/runs/${h.id}`)
    if (past) return { value: past.files.map(f => entry(f.name, f.mtimeMs)) }
    const files = Object.entries(fx.files).map(([name, mtime]) => entry(name, mtime))
    if (fx.beatAgeMs !== null) files.push(entry('heartbeat.json', clock.now() - fx.beatAgeMs))
    return { value: files }
  })
  on('fs.stat', (_: unknown, e: any) => {
    if (e.path === `${RUN}/snapshot.json`) {
      snapStats++
      return fx.snap && fx.hasRun ? fileStat(JSON.stringify(fx.snap), fx.snapMtime) : { deny: 'ENOENT' }
    }
    const past = fx.history.find(h => e.path.startsWith(`${STATE}/runs/${h.id}/`))
    if (e.path.endsWith('/snapshot.json')) return past?.snap ? fileStat(JSON.stringify(past.snap), past.mtimeMs) : { deny: 'ENOENT' }
    if (past) return fileStat('{}', past.mtimeMs) // its run.json
    return fileStat(runJson(), fx.files['run.json']!)
  })
  on('fs.read', (_: unknown, e: any) => {
    if (e.path in fx.others) return { value: fx.others[e.path] }
    const past = fx.history.find(h => e.path.startsWith(`${STATE}/runs/${h.id}/`))
    if (past) {
      const name = e.path.slice(`${STATE}/runs/${past.id}/`.length)
      if (name === 'snapshot.json' && past.snap) return { value: JSON.stringify(past.snap) }
      if (name === 'run.json') return { value: JSON.stringify({ id: past.id, started: past.started, finished: past.finished, tickets: {} }) }
      const file = past.files.find(f => f.name === name)
      if (file?.body !== undefined) return { value: file.body }
      return { deny: 'ENOENT' }
    }
    if (e.path === `${RUN}/snapshot.json`) {
      snapReads++
      if (fx.snapText !== undefined) return { value: fx.snapText }
      return fx.snap ? { value: JSON.stringify(fx.snap) } : { deny: 'ENOENT' }
    }
    if (e.path === `${RUN}/run.json`) return { value: runJson() }
    if (e.path === `${RUN}/log.txt`) return { value: fx.log.join('\n') + '\n' }
    const name = e.path.slice(RUN.length + 1)
    reads.push({ name, offset: e.offset, length: e.length })
    const all = fx.contents[name]
    if (all !== undefined) {
      const from = e.offset ?? 0
      return { value: all.slice(from, e.length === undefined ? undefined : from + e.length) }
    }
    return { deny: 'ENOENT' }
  })
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  return clock
}

async function start($: any, on: any, change?: (f: Fixture) => void) {
  fx = fixture()
  stateAt('/repo/.git/supersprint')
  reads = []
  snapStats = 0
  snapReads = 0
  copied = []
  diffs = []
  opens = 0
  cli = []
  notes = []
  prompts = []
  commands = []
  change?.(fx)
  const clock = project(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  return clock
}

const text = async (ui: any, query: RegExp) => (await ui.find({ type: 'Text', text: query }))?.text as string | undefined

// --- edits of a golden, as the run model would write them -------------------------------------

// #824's reviewers finished and its handoff started at `when`.
function handedOff(s: Snapshot, when: number): Snapshot {
  const t = tk(s, '824')
  Object.assign(t, { stage: 'handoff', phase: 'Handoff', running: [{ label: 'handoff', startMs: when, tool: 'claude' }] })
  t.steps = [
    ...t.steps.filter(x => x.name !== 'review'),
    { name: 'review', state: 'done', startMs: at('11:39:58'), endMs: when, marks: { done: 3, total: 3 } },
    { name: 'handoff', state: 'running', startMs: when, endMs: null },
  ]
  s.phases = [
    { name: 'Plan', done: 3, total: 4 },
    { name: 'Build', done: 2, total: 2 },
    { name: 'Review', done: 2, total: 2 },
    { name: 'Handoff', done: 1, total: 2 },
  ]
  s.progress = { done: 7, total: 12 }
  s.lastChangeMs = when
  s.writtenAtMs = when
  return s
}

// #826 came to need the person, instead of being deferred.
function needs826(s: Snapshot): Snapshot {
  Object.assign(tk(s, '826'), { status: 'needs-human', why: 'overlaps #824 on runs.ts' })
  s.counts = { ready: 1, needsHuman: 1, deferred: 0 }
  s.countsText = '1 ready · 1 needs you'
  s.progress = { done: 10, total: 16 }
  s.phases = [
    { name: 'Plan', done: 3, total: 4 },
    { name: 'Build', done: 3, total: 3 },
    { name: 'Review', done: 2, total: 3 },
    { name: 'Handoff', done: 2, total: 3 },
  ]
  return s
}

// The run finished at `when`, as it stood; nothing of it runs any more.
function finished(s: Snapshot, when: number, hhmm: string): Snapshot {
  for (const t of s.tickets) t.running = []
  Object.assign(s, { liveness: 'finished', finishedMs: when, nowMs: when, lastChangeMs: when, writtenAtMs: when, estimateMs: null })
  s.livenessLabel = [`finished ${hhmm}`, s.countsText].filter(Boolean).join(' · ')
  return s
}

// #824's spec reviewer runs on claude, and its stream says what it does.
function claudeSpec(s: Snapshot): Snapshot {
  const a = tk(s, '824').running.find(x => x.label === 'review-spec')!
  Object.assign(a, { tool: 'claude', model: 'claude-opus-5-5', action: 'Bash pytest -k runs -q', contextTokens: 620004, contextPct: 62 })
  return s
}

test('the phase a ticket is in is blue, and an empty one runs instead of sitting gray', () => {
  const live = { liveness: 'running' as const, tickets: [{ phase: 'Build' as const }] }
  expect(phaseMark({ name: 'Plan', done: 1, total: 1 }, live)).toEqual({ color: 'success', value: 1 })
  expect(phaseMark({ name: 'Build', done: 0, total: 1 }, live)).toEqual({ color: 'suggestion' })
  expect(phaseMark({ name: 'Build', done: 1, total: 2 }, live)).toEqual({ color: 'suggestion', value: 1 })
  expect(phaseMark({ name: 'Review', done: 0, total: 1 }, live)).toEqual({ value: 0 })
  expect(phaseMark({ name: 'Build', done: 0, total: 1 }, { liveness: 'stopped', tickets: live.tickets })).toEqual({ value: 0 })
})

test('the pane shows a bar per phase, the run progress, and each ticket with its strip', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await text(ui, /run 20261027-113232/)).toMatch(/running · 7m28s/)
  expect((await text(ui, /^Plan \d/))).toMatch(/3\/4/)
  expect((await text(ui, /^Build \d/))).toMatch(/2\/2/) // #824 has moved on to review
  expect((await text(ui, /^Review \d/))).toMatch(/1\/2/)
  expect((await text(ui, /^Handoff \d/))).toMatch(/1\/2/)
  expect((await text(ui, /^Run \d/))).toMatch(/6\/12 steps/) // deferred #826 not counted

  const busy = await text(ui, /#824 Show runs/)
  expect(busy).toMatch(/review-correctness 2s, review-spec 2s/) // the reviewers still running, and for how long
  expect(busy).toMatch(/3 files \+120 −4, 1 new/)
  expect(busy).toMatch(/1 fix round/)
  expect(busy).toMatch(/high risk/)
  // the strip: each step with its duration; the review round shows its reviewers, one done
  expect(await text(ui, /✔ plan 1m08s \(3 files\) → ✔ implement 4m19s → ● review ●○○ 2s/)).toBeDefined()
  expect(await text(ui, /#826/)).toMatch(/overlaps #824 on runs.ts/)
  await ui.unmount()
})

test('a waiting ticket says whom it waits for and how long, and its strip shows the wait', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /#827 Archive runs/)).toMatch(/waits for #824 · 6m20s/)
  expect(await text(ui, /⏸ waited for #824 6m20s/)).toBeDefined()
  await ui.unmount()
})

test('a finished wait and a re-plan show on the strip, and the reason is gone once it moves on', async ($, on) => {
  await start($, on, f => {
    const t = tk(f.snap!, '827')
    Object.assign(t, { stage: 'implement', phase: 'Build', why: '', running: [{ label: 'implement', startMs: at('11:37:01'), tool: 'claude' }] })
    t.steps = [
      { name: 'waited', state: 'done', startMs: at('11:33:40'), endMs: at('11:36:01'), note: '#824' },
      { name: 're-plan', state: 'done', startMs: at('11:36:01'), endMs: at('11:37:00') },
      { name: 'implement', state: 'running', startMs: at('11:37:01'), endMs: null },
    ]
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /⏸|✔ waited/)).toMatch(/✔ waited for #824 2m21s → ✔ re-plan 59s → ● implement 2m59s/)
  expect(await text(ui, /#827 Archive runs/)).not.toMatch(/waits for/)
  await ui.unmount()
})

test('the phases move within a second of the runner writing', async ($, on) => {
  const clock = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await text(ui, /^Review \d/))).toMatch(/1\/2/)

  write(handedOff(golden('mid-build'), at('11:40:00'))) // #824's reviewers finish and its handoff starts
  await clock.advance(1000)

  expect((await text(ui, /^Review \d/))).toMatch(/2\/2/)
  expect((await text(ui, /^Handoff \d/))).toMatch(/1\/2/)
  expect(await text(ui, /#824 Show runs/)).toMatch(/handoff 1s/)
  expect(await text(ui, /✔ review ●●● 2s → ● handoff 1s/)).toBeDefined()
  await ui.unmount()
})

test('a long agent call with a live runner is never stopped', async ($, on) => {
  await start($, on, f => {
    f.now = at('12:10:00') // run.json last written half an hour ago
    f.snap!.writtenAtMs = f.now - 3000 // but the runner still writes the snapshot
    f.pidAlive = false // which is enough: a fresh snapshot is never stopped
  })
  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  const header = await text(band, /supersprint/)
  expect(header).toMatch(/ running · 37m28s/)
  expect(header).not.toMatch(/stopped|quiet/)
  expect(asked()).toBe(0)
  await band.unmount()
})

test('a live run with nothing written for 10 minutes is quiet, not stopped', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('quiet')
    f.now = f.snap.nowMs
  })
  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  expect(await text(band, /supersprint/)).toMatch(/quiet for 11m \(agents may still be working\)/)
  await band.unmount()
})

test('a stopped snapshot reads as stopped, with the resume command', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('stopped')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/stopped · resume: supersprint.py run --resume 20261027-113232 --detach/)
  expect(await text(ui, /#824 Show runs/)).toMatch(/stopped at review-spec/) // no agent counts up in a dead run
  await ui.unmount()
})

test('a stale snapshot and a dead runner ask the CLI once, which says stopped', async ($, on) => {
  const clock = await start($, on, f => {
    f.now = START + 60_000 // nobody wrote the snapshot for a minute
    f.pidAlive = false
    answers(golden('stopped'))
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/stopped · resume: supersprint.py run --resume 20261027-113232 --detach/)
  expect(await text(ui, /#824 Show runs/)).toMatch(/stopped at review-spec/)
  for (let i = 0; i < 4; i++) await clock.advance(5000)
  expect(asked()).toBe(1) // the answer holds until the file changes
  await ui.unmount()
})

test('a dead runner whose heartbeat is still fresh is asked about again, until the CLI says stopped', async ($, on) => {
  const clock = await start($, on, f => {
    f.now = START + 20_000
    f.pidAlive = false
    answers({ ...golden('mid-build'), nowMs: f.now, writtenAtMs: f.now }) // the heartbeat is a few seconds old
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· running ·/)
  answers(golden('stopped'))
  for (let i = 0; i < 5; i++) await clock.advance(1000)
  expect(await text(ui, /run 20261027-113232/)).toMatch(/stopped · resume/)
  expect(asked()).toBe(2)
  await ui.unmount()
})

test('a stale snapshot alone is not enough: a live runner is still running', async ($, on) => {
  await start($, on, f => {
    f.now = START + 60_000
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· running ·/)
  expect(asked()).toBe(0)
  await ui.unmount()
})

test('a stale snapshot, a dead runner and a CLI that fails read as stopped, in the run model\'s words', async ($, on) => {
  await start($, on, f => {
    f.now = START + 60_000
    f.pidAlive = false
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/stopped · resume: supersprint.py run --resume 20261027-113232 --detach · 7m26s/)
  expect(await text(ui, /#824 Show runs/)).toMatch(/stopped at review-spec/)
  await ui.unmount()
})

test('a finished run says when and how it ended', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('finished')
    f.now = f.snap.writtenAtMs
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/finished 11:40 · 1 ready · 1 needs you · 2 deferred · 7m28s/)
  await ui.unmount()
})

test('an agent call that failed is not shown as running', async ($, on) => {
  await start($, on, f => {
    const t = tk(f.snap!, '824')
    t.running = t.running.filter(a => a.label !== 'review-spec')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const busy = await text(ui, /#824 Show runs/)
  expect(busy).toMatch(/review-correctness 2s/)
  expect(busy).not.toMatch(/review-spec/)
  await ui.unmount()
})

test('a finished review round says what it found', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('finished')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /✔ review ●● 1m29s/)).toMatch(/✔ review ●● 1m29s \(1 major, 2 minor\)/)
  await ui.unmount()
})

test('when the run has ended, an agent that never answered is not shown running', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('stopped')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /review ●○○/)).toMatch(/✖ review ●○○/)
  expect(await text(ui, /#824 Show runs/)).not.toMatch(/review-spec \d/)
  await ui.unmount()
})

test('a run that has just started is not stopped before its first write', async ($, on) => {
  await start($, on, f => {
    f.snap!.startedMs = START - 8000 // eight seconds after it was created
    f.snap!.writtenAtMs = START - 60_000
    f.pidAlive = false // and its pid not written yet
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· running ·/)
  expect(asked()).toBe(0)
  await ui.unmount()
})

test('without a run the pane says so', async ($, on) => {
  on('session.root', () => ({ value: '/elsewhere' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: 'not a git repository', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.exists', () => ({ value: false }))
  on('clock.now', () => ({ value: START }))
  on('clock.every', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'supersprint-panel' } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('No supersprint run in this project yet.')
  await ui.unmount()
})

test('a project set up as agent-loop shows its run from the old state folder, through the CLI', async ($, on) => {
  await start($, on, f => {
    stateAt('/repo/.git/agent-loop')
    f.snap = null // a run from before the snapshot file
    answers(golden('legacy'))
  })
  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  expect(await text(band, /supersprint/)).toMatch(/stopped · resume: supersprint.py run --resume 20261027-113232 --detach · 1m09s/)
  await band.unmount()
})

test('the band above the prompt shows the run, one line per ticket', async ($, on) => {
  await start($, on)
  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  expect(await text(band, /supersprint/)).toMatch(/running · 7m28s · Plan 3\/4  Build 2\/2  Review 1\/2  Handoff 1\/2/)
  expect(await text(band, /#824/)).toMatch(/review-correctness 2s, review-spec 2s · 3 files \+120 −4, 1 new · 1 fix round · high risk/)
  expect(await text(band, /#825/)).toMatch(/✔ #825 Filter runs · ready$/) // a finished ticket: no diff
  await band.unmount()
})

test('a short band keeps the header and counts the rest', async ($, on) => {
  await start($, on)
  const band = await $.ui.mount({ ...BAND(3), surface: 'terminal' })
  expect(await text(band, /#824/)).toMatch(/#824/)
  expect((await band.find({ type: 'Text', text: /^\+[0-9]+ more$/ }))?.text).toBe('+3 more')
  await band.unmount()
})

test('without a run the band makes way', async ($, on) => {
  on('session.root', () => ({ value: '/elsewhere' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.exists', () => ({ value: false }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: START }))
  on('command.register', () => ({ value: { command: 'supersprint-panel' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine band</Text>
  })
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: true })

  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  expect((await band.find({ type: 'Text' }))?.text).toBe('engine band')
  await band.unmount()
})

// --- reading the snapshot ------------------------------------------------------------------------

test('each tick stats the snapshot once, and reads it only when it changed', async ($, on) => {
  const clock = await start($, on)
  const stats = snapStats
  const readsBefore = snapReads
  expect(readsBefore).toBe(1)
  for (let i = 0; i < 3; i++) await clock.advance(1000)
  expect(snapStats - stats).toBe(3)
  expect(snapReads).toBe(readsBefore) // unchanged: not read again
  write(handedOff(golden('mid-build'), at('11:40:03')))
  await clock.advance(1000)
  expect(snapStats - stats).toBe(4)
  expect(snapReads).toBe(readsBefore + 1)
})

test('a live run counts up every second between the runner\'s writes', async ($, on) => {
  const clock = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/running · 7m28s/)
  await clock.advance(1000)
  expect(await text(ui, /run 20261027-113232/)).toMatch(/running · 7m29s/)
  expect(await text(ui, /#824 Show runs/)).toMatch(/review-correctness 3s, review-spec 3s/)
  expect(snapReads).toBe(1)
  await ui.unmount()
})

for (const name of Object.keys(GOLDEN)) {
  test(`the pane and the band say what \`snapshot --json\` says: ${name}`, async ($, on) => {
    const s = golden(name)
    await start($, on, f => {
      f.snap = s
      f.now = s.nowMs
    })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await text(ui, /^run 20261027-113232/)).toContain(` · ${s.livenessLabel} · `)
    for (const p of s.phases) expect(await text(ui, new RegExp(`^${p.name} \\d`))).toContain(`${p.done}/${p.total}`)
    await ui.unmount()
    const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
    const header = (await text(band, /^supersprint/)) ?? ''
    expect(header).toContain(`supersprint ${s.livenessLabel} · `)
    for (const p of s.phases) expect(header).toContain(`${p.name} ${p.done}/${p.total}`)
    await band.unmount()
    if (s.liveness === 'finished') {
      const line = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
      expect(await text(line, /^supersprint/)).toContain(`finished · ${s.countsText} · `)
      await line.unmount()
    }
  })
}

test('the words come from the snapshot verbatim, in the notification too', async ($, on) => {
  const clock = await start($, on)
  const s = finished(golden('mid-build'), at('11:40:02'), '11:40')
  Object.assign(s, { countsText: 'X-COUNTS', livenessLabel: 'X-LABEL' })
  write(s)
  await clock.advance(1000)
  expect(notes).toEqual([`Run ${RUN_ID} finished · X-COUNTS`])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /^run 20261027-113232/)).toMatch(/ · X-LABEL · /)
  await ui.unmount()
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect(await text(band, /^supersprint/)).toMatch(/ · finished · X-COUNTS · /)
  await band.unmount()
  write({ ...golden('quiet'), quietMinutes: 42, writtenAtMs: at('11:40:04') })
  await clock.advance(5000)
  const quiet = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect(await text(quiet, /^supersprint/)).toMatch(/ · quiet for 42m · /)
  await quiet.unmount()
})

test('a snapshot of a shape the panel does not know asks the CLI, and shows its answer', async ($, on) => {
  await start($, on, f => {
    f.snap = { ...golden('mid-build'), shape: 'run-snapshot-99', tools: 'from the file' }
    answers({ ...golden('mid-build'), tools: 'from the CLI' })
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· from the CLI$/)
  expect(asked()).toBe(1)
  await ui.unmount()
})

test('a CLI answer of an unknown shape is declined: the last good snapshot stays, and nothing is announced', async ($, on) => {
  const clock = await start($, on)
  const foreign = { ...needs826(finished(golden('mid-build'), at('11:40:01'), '11:40')), shape: 'run-snapshot-99' }
  answers(foreign)
  write(foreign)
  await clock.advance(1000)
  expect(asked()).toBe(1)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· running ·/)
  expect(notes).toEqual([])
  await ui.unmount()
})

test('with no good snapshot at all, an unknown shape shows no run', async ($, on) => {
  await start($, on, f => {
    f.snap = { ...golden('mid-build'), shape: 'run-snapshot-99' }
    answers({ ...golden('finished'), shape: 'run-snapshot-99' })
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('No supersprint run in this project yet.')
  expect(notes).toEqual([])
  await ui.unmount()
})

test('a damaged snapshot file asks the CLI when there is no earlier one, and keeps the earlier one otherwise', async ($, on) => {
  const clock = await start($, on, f => {
    f.snapText = '{"shape": "run-snapshot-1", "liv'
    answers({ ...golden('mid-build'), tools: 'from the CLI' })
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· from the CLI$/)
  fx.snapText = undefined
  write({ ...golden('mid-build'), tools: 'from the file' })
  await clock.advance(1000)
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· from the file$/)
  fx.snapText = '{"half'
  write(golden('finished'))
  await clock.advance(1000)
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· running · .*· from the file$/) // the earlier file stays
  expect(asked()).toBe(1)
  await ui.unmount()
})

test('a run without a snapshot file asks the CLI, at most every five seconds', async ($, on) => {
  const clock = await start($, on, f => {
    f.snap = null
    answers(golden('mid-build'))
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/running · 7m28s/)
  for (let i = 0; i < 4; i++) await clock.advance(1000)
  expect(asked()).toBe(1)
  expect(await text(ui, /run 20261027-113232/)).toMatch(/running · 7m32s/) // its clock still moves
  await clock.advance(1000)
  expect(asked()).toBe(2)
  await ui.unmount()
})

// --- what each agent is doing ----------------------------------------------------------------

// An agent log as the runner writes it: the command, then one JSON event per line.
const streamLog = (cmd: string, events: object[]) => `$ ${cmd}\n--- stdout\n${events.map(e => JSON.stringify(e)).join('\n')}\n`
const claudeCall = (name: string, input: object, context: number) => ({
  type: 'assistant',
  message: {
    model: 'claude-opus-5-5',
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'toolu_0', name, input }],
    usage: { input_tokens: 4, cache_creation_input_tokens: 20000, cache_read_input_tokens: context - 20004, output_tokens: 20 },
  },
})
const CLAUDE_LOG = streamLog('claude -p --output-format stream-json --verbose --json-schema {…}', [
  { type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: ['Bash', 'Read'] },
  claudeCall('Read', { file_path: '/w/824/app/runs.ts' }, 21004),
  { type: 'user', message: { role: 'user', content: [{ tool_use_id: 'toolu_0', type: 'tool_result', content: 'export function runs() {}' }] } },
  claudeCall('Bash', { command: 'pytest -k runs -q', description: 'Run the runs tests' }, 620004),
])

test('a running agent shows its tool, model, latest tool call and context', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('streams')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /● review-spec · /)).toMatch(/review-spec · claude claude-haiku-5-5 · 2s · answering · ctx 28k$/)
  expect(await text(ui, /● implement · /)).toMatch(/implement · cursor Grok 4\.7 256K High Fast · 2m59s · \$ git ls-files$/)
  await ui.unmount()
})

test('a running agent whose context window is known shows how full it is', async ($, on) => {
  await start($, on, f => {
    f.snap = claudeSpec(golden('mid-build'))
  })
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(pane, /● review-spec · /)).toMatch(/review-spec · claude claude-opus-5-5 · 2s · Bash pytest -k runs -q · ctx ▓▓▓░░ 62%$/)
  await pane.unmount()
})

test('an agent whose stream says nothing readable still shows its tool and time', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /● review-correctness · /)).toMatch(/review-correctness · codex · 2s$/)
  expect(await text(ui, /● review-spec · /)).toMatch(/review-spec · codex · 2s$/)
  await ui.unmount()
})

test('the header totals what the finished agents reported, and each step shows its own', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('finished')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/7m28s · 62k tok · \$0\.30 · /)
  const strip824 = await text(ui, /✔ plan 1m08s/)
  expect(strip824).toMatch(/✔ plan 1m08s \(3 files · 21k tok · \$0\.05\)/)
  expect(strip824).toMatch(/✔ implement 4m19s \(40k tok · \$0\.25\)/)
  expect(await text(ui, /✔ implement 2m19s/)).toMatch(/\(1k tok\) → /)
  await ui.unmount()
})

test('a handoff that failed twice shows why, and the ticket points at resume', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('finished')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /✖ #824/)).toMatch(/failed twice; `supersprint.py run --resume 20261027-113232` tries only the handoff again/)
  expect(await text(ui, /✖ handoff/)).toMatch(/✖ handoff 0s \(claude exited 1: overloaded\)/)
  await ui.unmount()
})

// --- keyboard and drill-down ---------------------------------------------------------------

const POINTED = /^▸ /
const pointed = async (ui: any) => (await ui.findAll({ type: 'Text', text: POINTED })).map((t: any) => t.text as string)

test('every ticket and running agent is a row the keyboard reaches, and j and k move the focus', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const keys = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key)
  expect(keys).toEqual(expect.arrayContaining(['t:824', 'a:824:review-correctness', 'a:824:review-spec', 't:825', 't:826', 't:827']))
  expect(await pointed(ui)).toEqual([]) // nothing focused yet

  await ui.press({ key: 'key-down' })
  expect((await pointed(ui))[0]).toMatch(/^▸ ● #824 Show runs/)
  await ui.press({ key: 'key-down' })
  expect((await pointed(ui))[0]).toMatch(/review-correctness/) // its running agents come right under it
  await ui.press({ key: 'key-up' })
  await ui.press({ key: 'key-up' }) // past the top it stays on the first row
  expect((await pointed(ui))[0]).toMatch(/#824/)
  await ui.unmount()
})

test('a refresh while a row is focused keeps the focus on it', async ($, on) => {
  const clock = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (let i = 0; i < 4; i++) await ui.press({ key: 'key-down' }) // #824, its two agents, #825
  expect((await pointed(ui))[0]).toMatch(/#825/)
  write(handedOff(golden('mid-build'), at('11:40:01')))
  await clock.advance(1000)
  expect(await text(ui, /#824 Show runs/)).toMatch(/handoff/) // the run moved on…
  expect((await pointed(ui))[0]).toMatch(/#825/) // …and the focus stayed on #825, though rows above it changed
  await ui.unmount()
})

// #824 with a plan, a first review that found things (one refuted), a fix round and a handoff.
function reviewed(f: Fixture) {
  Object.assign(tk(f.snap!, '824'), { stage: 'done', phase: 'Done', status: 'ready', running: [] })
  f.tickets['824'] = { ...(f.tickets['824'] as object), stage: 'done', status: 'ready', commit: 'abc1234' }
  Object.assign(f.files, {
    '824.round0.json': at('11:39:59'),
    '824.fix1.prompt.md': at('11:40:00'),
    '824.fix1.json': at('11:41:00'),
    '824.review-spec.json': at('11:39:59'),
    '824.review-correctness.json': at('11:39:59'),
    '824.handoff.prompt.md': at('11:41:10'),
    '824.handoff.json': at('11:42:00'),
  })
  f.contents['824.plan.json'] = JSON.stringify({ summary: 'Read only the run headers.', files: ['runs.ts', 'api.ts'] })
  f.contents['824.round0.json'] = JSON.stringify({
    findings: [
      { severity: 'minor', file: 'api.ts', line: 3, issue: 'A name reads oddly.', lens: 'standards' },
      { severity: 'major', file: 'runs.ts', line: 12, issue: 'The payload is still read for archived runs.', lens: 'correctness', verified: true },
    ],
    refuted: [{ severity: 'blocker', file: 'runs.ts', line: 40, issue: 'The cache is never cleared.', lens: 'correctness' }],
  })
  f.contents['824.fix1.json'] = JSON.stringify({ summary: 'Archived runs now skip the payload too.' })
  f.others[`${STATE}/handoffs/824.md`] = '---\nid: 824\n---\n\n## Summary\nRuns load without their payload.\n'
  f.stat = ' runs.ts | 12 ++++++++----\n api.ts  |  4 ++--\n 2 files changed, 10 insertions(+), 6 deletions(-)\n'
  f.log = [...f.log, '2026-10-27T11:42:00 #824 ready']
}

test('Enter on a ticket shows its plan, findings by severity, fixes, change, handoff note and copy keys', async ($, on) => {
  await start($, on, reviewed)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't:824' })

  expect(await text(ui, /^run 20261027-113232 › /)).toMatch(/› #824 Show runs without reading their payload$/)
  expect(await text(ui, /Read only the run headers/)).toBeDefined()
  expect(await text(ui, /^2 files: /)).toMatch(/runs\.ts, api\.ts/)
  expect(await text(ui, /^Review/)).toMatch(/1 major, 1 minor/) // the refuted blocker is not counted
  const findings = (await ui.findAll({ type: 'Text', text: /^ {2}(blocker|major|minor) \(/ })).map((t: any) => t.text as string)
  expect(findings[0]).toMatch(/major \(correctness · confirmed\) runs\.ts:12 The payload is still read/) // worst first
  expect(findings[1]).toMatch(/minor \(standards\) api\.ts:3/)
  expect(findings[2]).toMatch(/blocker \(correctness · refuted\) runs\.ts:40/) // refuted ones last, marked
  expect(await text(ui, /→ fix 1/)).toMatch(/fix 1: Archived runs now skip the payload too\./)
  expect((await ui.find({ type: 'Code' }))?.text).toMatch(/2 files changed, 10 insertions/)
  expect(await text(ui, /against origin\/main/)).toBeDefined()
  expect(diffs).toEqual(['f0rk000']) // from where it branched off, not the base's tip
  expect((await ui.find({ type: 'Markdown' }))?.text).toMatch(/Runs load without their payload/) // the note without its front matter

  await ui.press({ key: 'copy-branch' })
  await ui.press({ key: 'copy-commit' })
  expect(copied).toEqual(['feat/824', 'abc1234'])
  await ui.unmount()
})

test('Enter on a ticket then on an agent, then back twice, returns to the same row', async ($, on) => {
  await start($, on, f => {
    f.snap = claudeSpec(golden('mid-build'))
    f.files['824.review-spec.log'] = at('11:39:59')
    f.contents['824.review-spec.log'] = CLAUDE_LOG
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-down' })
  await ui.press({ key: 't:824' }) // Enter on the focused row presses it
  const agents = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key).filter((k: string) => k.startsWith('a:'))
  expect(agents).toEqual(['a:824:plan', 'a:824:implement', 'a:824:review-correctness', 'a:824:review-spec', 'a:824:review-standards'])

  await ui.press({ key: 'a:824:review-spec' })
  expect(await text(ui, /› review-spec$/)).toBeDefined()
  expect(await text(ui, /^● #824 review-spec/)).toMatch(/claude claude-opus-5-5 · running 2s/)
  expect(await text(ui, /⚙ Read/)).toMatch(/Read \/w\/824\/app\/runs\.ts/) // what it did, live
  expect(await text(ui, /⚙ Bash/)).toMatch(/pytest -k runs -q/)

  await ui.press({ key: 'key-back' })
  expect(await text(ui, /^Agents · 5/)).toBeDefined()
  expect((await pointed(ui))[0]).toMatch(/review-spec/) // the agent it was opened from
  await ui.press({ key: 'key-back' })
  expect((await pointed(ui))[0]).toMatch(/^▸ ● #824/) // and the ticket on the run screen
  await ui.unmount()
})

test('a finished agent shows its answer, usage and the start of its prompt; p shows the whole prompt', async ($, on) => {
  await start($, on, f => {
    f.contents['824.review-standards.json'] = JSON.stringify({
      findings: [{ severity: 'minor', issue: 'A name reads oddly.' }],
      usage: { tool: 'codex', model: 'gpt-5', inputTokens: 30000, outputTokens: 2000, costUsd: 0.12, durationMs: 61000, exitCode: 0 },
    })
    f.contents['824.review-standards.prompt.md'] = Array.from({ length: 45 }, (_, i) => `line ${i + 1}`).join('\n')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't:824' })
  await ui.press({ key: 'a:824:review-standards' })

  expect(await text(ui, /^✔ #824 review-standards/)).toMatch(/codex gpt-5 · done in 1m01s · 32k tok · \$0\.12 · exit 0/)
  const [answer, prompt] = (await ui.findAll({ type: 'Code' })).map((c: any) => c.text as string)
  expect(answer).toMatch(/"A name reads oddly\."/)
  expect(answer).not.toMatch(/usage/) // the usage is shown above, not in the answer
  expect(await text(ui, /^Prompt/)).toMatch(/first 30 of 45 lines · p shows all/)
  expect(prompt).toMatch(/line 30$/)

  await ui.press({ key: 'key-expand' })
  expect(await text(ui, /^Prompt/)).toMatch(/45 lines/)
  expect((await ui.findAll({ type: 'Code' }))[1]?.text).toMatch(/line 45$/)
  await ui.unmount()
})

test('? lists exactly the keys that work on the screen shown', async ($, on) => {
  await start($, on, reviewed)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const help = async () => (await ui.findAll({ type: 'Text', text: /^\S+( \S+)? +\S/ })).map((t: any) => t.text as string).join('\n')

  await ui.press({ key: 'key-help' })
  expect(await text(ui, /^Keys · /)).toBe('Keys · run')
  let listed = await help()
  expect(listed).toMatch(/j ↓ +next/)
  expect(listed).toMatch(/\/ +filter tickets/)
  expect(listed).not.toMatch(/back|copy/)
  const bar = (await ui.findAll({ type: 'Button' })).map((b: any) => b.key).filter((k: string) => k.startsWith('key-'))
  expect(bar).toEqual(['key-down', 'key-up', 'key-filter', 'key-place-board', 'key-place-runs', 'key-place-run', 'key-place-ship', 'key-stop-run', 'key-findings', 'key-help'])

  await ui.press({ key: 't:824' }) // opening a screen closes the help
  expect(await text(ui, /^Keys · /)).toBeUndefined()
  await ui.press({ key: 'key-help' })
  listed = await help()
  expect(listed).toMatch(/esc h +back/)
  expect(listed).toMatch(/b +copy branch/)
  expect(listed).toMatch(/c +copy commit/)
  expect(listed).not.toMatch(/filter/)
  await ui.unmount()
})

test('/ filters the tickets by id or name', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-filter' })
  await ui.input({ key: 'filter', text: 'filter' })
  expect(await text(ui, /^Tickets · /)).toBe('Tickets · 1 of 4 matching “filter”')
  expect(await text(ui, /#825/)).toBeDefined()
  expect(await text(ui, /#824 Show/)).toBeUndefined()
  expect(await text(ui, /^filter: filter/)).toMatch(/esc clears/)
  await ui.press({ key: 'key-down' })
  expect((await pointed(ui))[0]).toMatch(/#825/) // j moves over what the filter shows
  await ui.unmount()
})

test('a narrow pane drops cost, then tokens, then the context bar, then the model; names stay', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('streams')
    Object.assign(tk(f.snap, '824').steps.find(x => x.name === 'implement')!, { tokens: 40000, costUsd: 0.25 })
  })
  const width = async (cols: number) => {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: cols }, surface: 'terminal' })
    const got = { strip: (await text(ui, /✔ implement 4m19s/)) ?? '', agent: (await text(ui, /● review-spec · /)) ?? '' }
    await ui.unmount()
    return got
  }
  let got = await width(160)
  expect(got.strip).toMatch(/implement 4m19s \(40k tok · \$0\.25\)/)
  expect(got.agent).toMatch(/claude claude-haiku-5-5 · .* · ctx 28k/)
  got = await width(105)
  expect(got.strip).toMatch(/implement 4m19s \(40k tok\)/)
  got = await width(95)
  expect(got.strip).toMatch(/implement 4m19s → /)
  expect(got.agent).toMatch(/ctx/)
  got = await width(85)
  expect(got.agent).not.toMatch(/ctx/)
  expect(got.agent).toMatch(/claude-haiku-5-5/)
  got = await width(75)
  expect(got.agent).toMatch(/review-spec · claude · 2s · answering/)
})

// Escape reaches the pane through a key hook the test kit cannot raise: its rule is tested here.
test('Escape undoes one layer at a time, help, filter field, screen, filter, then lets the pane close', () => {
  let n = opened({ ...EMPTY, filter: '82' }, { kind: 'ticket', id: '824' }, 't:824')
  n = { ...n, help: true }
  n = escaped(n)!
  expect(n.help).toBe(false)
  expect(n.stack).toHaveLength(1)
  n = escaped(n)!
  expect(n.stack).toHaveLength(0)
  expect(n.focus.run).toBe('t:824') // back on the row it was opened from
  expect(n.filter).toBe('82')
  n = escaped({ ...n, filtering: true })!
  expect(n.filtering).toBe(false)
  n = escaped(n)!
  expect(n.filter).toBe('')
  expect(escaped(n)).toBeUndefined() // nothing left: the pane closes as usual
  n = escaped({ ...EMPTY, pending: 'stop-run', notice: 'press x again to stop the run' })!
  expect(n.pending).toBeNull()
  expect(n.notice).toBe('')
  n = escaped({ ...EMPTY, findings: true })!
  expect(n.findings).toBe(false)
  n = escaped({ ...EMPTY, viewRun: '20261027-100000' })!
  expect(n.place).toBe('runs')
  expect(n.viewRun).toBeNull()
})

test('an open agent is read again only when its files change', async ($, on) => {
  const clock = await start($, on, f => {
    f.snap = claudeSpec(golden('mid-build'))
    f.files['824.review-spec.log'] = at('11:39:59')
    f.contents['824.review-spec.log'] = CLAUDE_LOG
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 't:824' })
  await ui.press({ key: 'a:824:review-spec' })
  const detailReads = () => reads.filter(r => r.name.startsWith('824.review-spec.')).length
  const before = detailReads()
  await clock.advance(1000)
  await clock.advance(1000)
  expect(detailReads()).toBe(before) // nothing changed: nothing read
  fx.contents['824.review-spec.log'] = CLAUDE_LOG + JSON.stringify(claudeCall('Edit', { file_path: '/w/824/app/api.ts' }, 630004)) + '\n'
  fx.files['824.review-spec.log'] = at('11:40:02')
  await clock.advance(1000)
  expect(detailReads()).toBeGreaterThan(before)
  expect(await text(ui, /⚙ Edit/)).toMatch(/Edit \/w\/824\/app\/api\.ts/) // the feed shows the new call
  await ui.unmount()
})

// --- the pane opens by itself when a sprint starts ---------------------------------------------

test('a sprint that starts opens the pane by itself, once', async ($, on) => {
  const clock = await start($, on, f => {
    f.hasRun = false
  })
  expect(opens).toBe(0)
  fx.hasRun = true // the sprint skill started a run
  await clock.advance(5000)
  expect(opens).toBe(1)
  await clock.advance(5000)
  expect(opens).toBe(1) // not again while it runs
})

test('the run already going when the session starts does not open the pane', async ($, on) => {
  const clock = await start($, on)
  await clock.advance(5000)
  expect(opens).toBe(0)
})

test('a stopped run that is resumed opens the pane again', async ($, on) => {
  const clock = await start($, on, f => {
    f.snap = golden('stopped')
  })
  await clock.advance(5000)
  expect(opens).toBe(0) // stopped: nothing started
  write({ ...golden('mid-build'), writtenAtMs: START + 5000 }) // run --resume
  await clock.advance(5000)
  expect(opens).toBe(1)
})

// --- actions, the one-line band, and the factory screens -----------------------------------

test('stopping the run or one ticket asks, then runs the stop command', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-stop-run' })
  expect(cli).toEqual([])
  expect(await text(ui, /press x again to stop the run/)).toBeDefined()
  await ui.press({ key: 'key-stop-run' })
  expect(cli).toEqual([['stop', '20261027-113232']])
  expect(await text(ui, /^Stopping the run$/)).toBeDefined()

  await ui.press({ key: 'key-down' }) // #824, still running
  await ui.press({ key: 'key-stop-ticket' })
  expect(await text(ui, /press s again to stop #824/)).toBeDefined()
  await ui.press({ key: 'key-stop-ticket' })
  expect(cli[1]).toEqual(['stop', '20261027-113232', '--ticket', '824'])
  expect(await text(ui, /^Stopping #824$/)).toBeDefined()
  await ui.unmount()
})

test('a stopped run resumes, and a failed handoff retries, after a second press', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('stopped')
    Object.assign(tk(f.snap, '824'), { stage: 'handoff', phase: 'Handoff', why: 'handoff failed: checks' })
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-resume' })
  await ui.press({ key: 'key-resume' })
  expect(cli.at(-1)).toEqual(['run', '--resume', '20261027-113232', '--detach'])
  await ui.press({ key: 'key-down' })
  await ui.press({ key: 'key-retry-handoff' })
  expect(await text(ui, /press t again to retry the handoff of #824/)).toBeDefined()
  await ui.press({ key: 'key-retry-handoff' })
  expect(cli.at(-1)).toEqual(['run', '--resume', '20261027-113232', '--detach'])
  await ui.unmount()
})

test('a planned run builds after a second press', async ($, on) => {
  await start($, on, f => {
    f.snap = { ...golden('finished'), planOnly: true }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-build' })
  await ui.press({ key: 'key-build' })
  expect(cli).toEqual([['run', '--resume', '20261027-113232', '--build', '--detach']])
  await ui.unmount()
})

test('mark ready confirms, then marks the ticket', async ($, on) => {
  await start($, on, f => {
    Object.assign(tk(f.snap!, '824'), { stage: 'done', phase: 'Done', status: 'needs-human', why: 'a reviewer disagreed', running: [] })
    f.cli['mark 824 ready'] = { stdout: '824 -> ready\n' }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-down' })
  await ui.press({ key: 'key-mark-ready' })
  await ui.press({ key: 'key-mark-ready' })
  expect(cli.at(-1)).toEqual(['mark', '824', 'ready'])
  expect(await text(ui, /^824 -> ready$/)).toBeDefined()
  await ui.unmount()
})

test('findings shows the CLI text, including where to fix it, without a confirmation', async ($, on) => {
  await start($, on, f => {
    f.cli['findings'] = { stdout: '- names: 2 tickets (confirmed; standards)\n  fix at the source: a REVIEW.md or AGENTS.md rule, or a lint rule if it is mechanical\n' }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-findings' })
  expect(cli).toEqual([['findings']])
  expect(await text(ui, /^Findings that recur$/)).toBeDefined()
  expect(await text(ui, /fix at the source/)).toMatch(/REVIEW\.md/)
  await ui.unmount()
})

test('the board selects tickets and starts or plans them; ship asks Claude', async ($, on) => {
  await start($, on, f => {
    f.cli['tickets --all'] = {
      stdout: JSON.stringify([
        { id: '900', ref: '#900', name: 'Ready one', status: 'ready', reason: '' },
        { id: '901', ref: '#901', name: 'Blocked one', status: 'blocked', reason: 'waiting on #900' },
      ]),
    }
    f.cli['handoffs'] = {
      stdout: JSON.stringify([
        { id: '825', status: 'ready', title: 'Filter runs', risk: 'high', body: '## Commit message\nfilter the runs list\n\n## Decisions\n- keep the index\n' },
        { id: '826', status: 'needs-human', title: 'Export runs', body: '' },
        { id: '830', status: 'shipped', title: 'Old one', pr: 'https://github.com/acme/repo/pull/12', body: '' },
      ]),
    }
    f.cli['stack plan'] = { stdout: JSON.stringify({ stacks: [{ tickets: [{ id: '825' }] }] }) }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-place-board' })
  expect(await text(ui, /^Ready /)).toMatch(/Ready/)
  expect(await text(ui, /#901/)).toMatch(/waiting on #900/)
  expect(await text(ui, /#824/)).toMatch(/Show runs/)
  expect(await text(ui, /^Needs you /)).toBeDefined()
  expect(await text(ui, /^Ready to ship /)).toBeDefined()

  await ui.press({ key: 'b:900' })
  await ui.press({ key: 'b:901' })
  await ui.press({ key: 'key-start' })
  expect(cli.some(a => a[0] === 'run')).toBe(false)
  await ui.press({ key: 'key-start' })
  expect(cli.at(-1)).toEqual(['run', '900', '901', '--detach'])

  await ui.press({ key: 'key-plan' })
  await ui.press({ key: 'key-plan' })
  expect(cli.at(-1)).toEqual(['run', '900', '901', '--plan', '--detach'])

  await ui.press({ key: 'key-place-ship' })
  expect(await text(ui, /#825/)).toMatch(/1 of 1/)
  expect(await text(ui, /#825/)).toMatch(/high risk/)
  expect(await text(ui, /#825/)).toMatch(/filter the runs list/)
  expect(await text(ui, /#830/)).toMatch(/https:\/\/github.com\/acme\/repo\/pull\/12/)
  await ui.press({ key: 'key-ship' })
  await ui.press({ key: 'key-ship' })
  expect(commands).toEqual(['/supersprint:ship #825'])
  expect(prompts).toEqual([])
  expect(await text(ui, /Asked Claude to ship #825/)).toBeDefined()
  await ui.unmount()
})

test('runs lists past runs and opens one', async ($, on) => {
  await start($, on, f => {
    const t0 = at('10:00:00')
    f.history = [
      {
        id: '20261027-100000',
        started: '2026-10-27T10:00:00',
        finished: '2026-10-27T10:20:00',
        mtimeMs: t0,
        files: [
          { name: 'run.json', mtimeMs: t0 },
          { name: '1.plan.json', mtimeMs: t0, body: JSON.stringify({ usage: { costUsd: 1.5 } }) },
        ],
        snap: { ...golden('finished'), runId: '20261027-100000' },
      },
    ]
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-place-runs' })
  expect(await text(ui, /20261027-100000/)).toMatch(/finished · 20m/)
  expect(await text(ui, /20261027-100000/)).toMatch(/\$1\.50/)
  expect(await text(ui, /20261027-113232/)).toMatch(/running/)
  await ui.press({ key: 'r:20261027-100000' })
  expect(await text(ui, /run 20261027-100000/)).toMatch(/finished/)
  await ui.unmount()
})

test('a stopped ticket is marked stopped', async ($, on) => {
  await start($, on, f => {
    Object.assign(tk(f.snap!, '827'), { stage: 'stopped', phase: 'Done', status: 'stopped', why: 'the run was stopped', steps: [] })
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /#827/)).toMatch(/■ #827 Archive runs/)
  expect(await text(ui, /#827/)).toMatch(/the run was stopped/)
  await ui.unmount()
})

test('one row of band is a single line, and it warns when a ticket needs you', async ($, on) => {
  await start($, on, f => {
    f.snap = needs826(f.snap!)
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await text(band, /supersprint/)
  expect(line).toMatch(/▓▓▓░░ 10\/16 · #824 review-correctness · 1 needs you · 7m28s/)
  expect(line).not.toMatch(/#825/)
  expect((await band.find({ type: 'Text', text: /supersprint/ }))?.props.color).toBe('warning')
  await band.unmount()
})

test('one row of band for a plain running run is in the running colour', async ($, on) => {
  await start($, on)
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect(await text(band, /supersprint/)).not.toMatch(/needs you|quiet|stopped|finished/)
  expect((await band.find({ type: 'Text', text: /supersprint/ }))?.props.color).toBe('suggestion')
  await band.unmount()
})

test('a ticket that comes to need you, and a run that finishes, are notified once each', async ($, on) => {
  const clock = await start($, on)
  expect(notes).toEqual([])
  write(needs826(golden('mid-build')))
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  write(finished(needs826(golden('mid-build')), at('11:40:03'), '11:40'))
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you', 'Run 20261027-113232 finished · 1 ready · 1 needs you'])
  await clock.advance(5000)
  expect(notes).toHaveLength(2)
})

test('a ticket that already needs you when the session starts is not announced', async ($, on) => {
  await start($, on, f => {
    f.snap = needs826(f.snap!)
  })
  expect(notes).toEqual([])
})

test('the time left is the run model\'s estimate', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('history')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/~6m30s left/)
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect(await text(band, /supersprint/)).toMatch(/~6m30s left/)
  await ui.unmount()
  await band.unmount()
})

test('a finished run older than half an hour leaves the band', async ($, on) => {
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine band</Text>
  })
  await start($, on, f => {
    f.snap = golden('finished') // finished 11:40
    f.now = at('12:20:00')
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect((await band.find({ type: 'Text' }))?.text).toBe('engine band')
  await band.unmount()
})

const bandLine = async (band: any) => (await band.find({ type: 'Text', text: /supersprint/ })) as { text: string; props: Record<string, unknown> } | undefined

test('one row of band for a finished run says finished and what it came to, with no empty field', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('finished')
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/^supersprint ▓+░* \d+\/\d+ · finished · 1 ready · 1 needs you · 2 deferred · 7m28s$/)
  expect(line?.text).not.toMatch(/·\s+·/)
  expect(line?.props.color).toBe('warning') // a ticket needs the person
  await band.unmount()
})

test('one row of band names a quiet run in the warning colour', async ($, on) => {
  await start($, on, f => {
    f.snap = golden('quiet')
    f.now = f.snap.nowMs
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/ · quiet for 11m · /)
  expect(line?.text).not.toMatch(/agents may still be working/)
  expect(line?.props.color).toBe('warning')
  await band.unmount()
})

test('one row of band names a stopped run and how to resume it, in the error colour', async ($, on) => {
  await start($, on, f => {
    f.snap = needs826(golden('stopped')) // stopped wins over needs-you: error, not warning
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/ · stopped · 1 needs you · [0-9hms]+ · resume: supersprint\.py run --resume 20261027-113232 --detach$/) // needs-you before the long hint, which is cut first
  expect(line?.text).not.toMatch(/left/) // a stopped run is not moving: no time left
  expect(line?.props.color).toBe('error')
  await band.unmount()
})

test('a narrow one-line band puts the state and needs-you first, so the time left is cut first', async ($, on) => {
  await start($, on, f => {
    f.snap = { ...needs826(golden('quiet')), estimateMs: 390_000 }
    f.now = f.snap.nowMs
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/^supersprint ▓+░* \d+\/\d+ · quiet for 11m · 1 needs you · 18m28s · ~\S+ left$/)
  expect(line?.props.wrap).toBe('truncate-end')
  await band.unmount()
})

test('a past run open in the pane leaves the band and the notifications on the newest run', async ($, on) => {
  const clock = await start($, on, f => {
    const t0 = at('10:00:00')
    f.history = [
      {
        id: '20261027-100000',
        started: '2026-10-27T10:00:00',
        finished: '2026-10-27T10:20:00',
        mtimeMs: t0,
        files: [{ name: 'run.json', mtimeMs: t0 }],
        snap: { ...golden('finished'), runId: '20261027-100000' },
      },
    ]
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-place-runs' })
  await ui.press({ key: 'r:20261027-100000' })
  expect(await text(ui, /run 20261027-100000/)).toMatch(/finished/)
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect((await bandLine(band))?.text).toMatch(/#824 review-correctness/)
  write(needs826(golden('mid-build')))
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  expect(await text(ui, /run 20261027-100000/)).toMatch(/finished/) // the pane still shows the past run
  expect((await bandLine(band))?.text).toMatch(/1 needs you/)
  await band.unmount()
  await ui.unmount()
})

test('a reload repeats no announcement, and announces what changed while it reloaded', async ($, on) => {
  const clock = await start($, on)
  write(needs826(golden('mid-build'))) // happens while the panel reloads: no tick sees it
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  expect(notes).toEqual(['#826 needs you'])
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  write(finished(needs826(golden('mid-build')), at('11:40:02'), '11:40'))
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  expect(notes).toEqual(['#826 needs you', 'Run 20261027-113232 finished · 1 ready · 1 needs you'])
})

test('a run that starts while the session watches announces a ticket that needs you at once', async ($, on) => {
  const clock = await start($, on, f => {
    f.hasRun = false
  })
  fx.hasRun = true
  fx.snap = needs826(golden('mid-build'))
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you'])
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you'])
})

test('a refresh that finds no run for a moment does not announce the same tickets again', async ($, on) => {
  const clock = await start($, on)
  write(needs826(golden('mid-build')))
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  fx.hasRun = false // the run folder could not be read, once
  await clock.advance(5000)
  fx.hasRun = true
  await clock.advance(5000)
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you'])
})
