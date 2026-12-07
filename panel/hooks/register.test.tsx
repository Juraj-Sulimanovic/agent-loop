import { expect, mock, test } from 'claude-code/testing'

import { EMPTY, escaped, opened } from './nav'
import { phaseMark } from './views'

const PANE = {
  plugin: 'agent-loop',
  component: 'Pane',
  requestId: 'agent-loop',
  props: {
    title: 'agent-loop',
    isFocused: false,
    bodyColumns: 160,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const BAND = (maxRows: number) => ({
  plugin: 'agent-loop',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows, bodyColumns: 160, scroll: { offset: 0, bodyRows: maxRows }, view: {} },
}) as const

const STATE = '/repo/.git/agent-loop'
const RUN = `${STATE}/runs/20261027-113232`
const at = (hms: string) => Date.parse(`2026-10-27T${hms}`)
const START = at('11:40:00')

// A run mid-build: #824 has two reviewers running, #825 is ready, #826 was deferred and #827
// waits for #824. Each test starts from this and changes what it needs.
type Fixture = {
  now: number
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
  planOnly: boolean
  cli: Record<string, { stdout: string; exitCode?: number; stderr?: string }> // agentloop.py args -> answer
  history: { id: string; started: string; finished: string | null; mtimeMs: number; files: { name: string; mtimeMs: number; body?: string }[] }[]
}

function fixture(): Fixture {
  return {
    now: START,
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
    planOnly: false,
    cli: {},
    history: [],
  }
}

let fx = fixture()

function runJson() {
  return JSON.stringify({
    id: '20261027-113232',
    started: '2026-10-27T11:32:32',
    finished: fx.finished,
    pid: 4242,
    ...(fx.planOnly ? { planOnly: true } : {}),
    agents: { default: 'claude', review: 'codex' },
    prepared: ['824', '825', '826', '827'].map(id => ({ id, worktree: `/w/${id}`, branch: `feat/${id}`, base: 'origin/main' })),
    tickets: fx.tickets,
  })
}

const sizeOf = (name: string) => (name === 'run.json' ? runJson().length : (fx.contents[name] ?? 'x').length)
const entry = (name: string, mtimeMs: number, kind = 'file') => ({ name, kind, size: sizeOf(name), mtimeMs, isLink: false })
let reads: { name: string; offset?: number; length?: number }[] = [] // what the panel read of the run folder
let copied: string[] = [] // what the panel put on the clipboard
let diffs: string[] = [] // what each git diff --stat compared against
let opens = 0 // how often the panel opened its pane
let cli: string[][] = [] // agentloop.py argv the panel ran
let notes: string[] = [] // notifications it raised
let prompts: string[] = [] // prompts it handed to Claude

// Returns the mocked clock: advancing it fires the panel's refresh timer.
function project(on: any) {
  const clock = mock.clock(on, { now: fx.now })
  on('session.root', () => ({ value: '/repo' }))
  on('process.run', (_: unknown, e: any) => {
    const argv: string[] = e.argv
    if (argv[0] === 'kill') return { value: { exitCode: fx.pidAlive ? 0 : 1, stdout: '', stderr: '' } }
    const script = argv.findIndex((a: string) => String(a).endsWith('agentloop.py'))
    if (script >= 0) {
      const args = argv.slice(script + 1)
      cli.push(args)
      const hit = fx.cli[args.join(' ')]
      if (hit) return { value: { exitCode: hit.exitCode ?? 0, stdout: hit.stdout, stderr: hit.stderr ?? '' } }
      const sub = args[0]
      if (sub === 'stack') return { value: { exitCode: 1, stdout: '', stderr: 'no ready tickets' } }
      const stdout = sub === 'findings' ? 'No finding recurred across the last 0 run(s).\n' : sub === 'tickets' || sub === 'handoffs' ? '[]\n' : '{}\n'
      return { value: { exitCode: 0, stdout, stderr: '' } }
    }
    if (argv.includes('--shortstat')) return { value: { exitCode: 0, stdout: ' 3 files changed, 120 insertions(+), 4 deletions(-)\n', stderr: '' } }
    if (argv.includes('merge-base')) return { value: { exitCode: 0, stdout: 'f0rk000\n', stderr: '' } }
    if (argv.includes('--stat')) {
      diffs.push(argv[argv.length - 1] as string)
      return { value: { exitCode: 0, stdout: fx.stat, stderr: '' } }
    }
    if (argv.includes('ls-files')) return { value: { exitCode: 0, stdout: 'app/new.py\n', stderr: '' } }
    return { value: { exitCode: 0, stdout: '/repo/.git\n', stderr: '' } }
  })
  on('command.register', () => ({ value: { command: 'agent-loop-panel' } }))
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
  on('fs.exists', (_: unknown, e: any) => ({ value: e.path === `${STATE}/config.json` || e.path === `${STATE}/runs` }))
  on('fs.list', (_: unknown, e: any) => {
    if (e.path === `${STATE}/runs`) {
      const runs = fx.hasRun ? [entry('20261027-113232', START, 'dir')] : []
      for (const h of fx.history) runs.push(entry(h.id, h.mtimeMs, 'dir'))
      return { value: runs }
    }
    const past = fx.history.find(h => e.path === `${STATE}/runs/${h.id}`)
    if (past) return { value: past.files.map(f => entry(f.name, f.mtimeMs)) }
    const files = Object.entries(fx.files).map(([name, mtime]) => entry(name, mtime))
    if (fx.beatAgeMs !== null) files.push(entry('heartbeat.json', clock.now() - fx.beatAgeMs))
    return { value: files }
  })
  on('fs.stat', () => ({ value: { kind: 'file', size: 1, mtimeMs: fx.files['run.json'], isLink: false } }))
  on('fs.read', (_: unknown, e: any) => {
    if (e.path in fx.others) return { value: fx.others[e.path] }
    const past = fx.history.find(h => e.path.startsWith(`${STATE}/runs/${h.id}/`))
    if (past) {
      const name = e.path.slice(`${STATE}/runs/${past.id}/`.length)
      if (name === 'run.json') return { value: JSON.stringify({ id: past.id, started: past.started, finished: past.finished, tickets: {} }) }
      const file = past.files.find(f => f.name === name)
      if (file?.body !== undefined) return { value: file.body }
      return { deny: 'ENOENT' }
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
  reads = []
  copied = []
  diffs = []
  opens = 0
  cli = []
  notes = []
  prompts = []
  change?.(fx)
  const clock = project(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  return clock
}

const text = async (ui: any, query: RegExp) => (await ui.find({ type: 'Text', text: query }))?.text as string | undefined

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
    f.tickets['827'] = { ref: '#827', name: 'Archive runs', stage: 'implement', why: '' }
    Object.assign(f.files, {
      '827.plan2.prompt.md': at('11:36:01'),
      '827.plan2.json': at('11:37:00'),
      '827.implement.prompt.md': at('11:37:01'),
    })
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

  // #824's reviewers finish and its handoff starts
  fx.tickets['824'] = { ...fx.tickets['824'], stage: 'handoff' }
  Object.assign(fx.files, {
    '824.review-spec.json': at('11:40:00'),
    '824.review-correctness.json': at('11:40:00'),
    '824.handoff.prompt.md': at('11:40:00'),
    'run.json': at('11:40:00'),
  })
  await clock.advance(1000)

  expect((await text(ui, /^Review \d/))).toMatch(/2\/2/)
  expect((await text(ui, /^Handoff \d/))).toMatch(/1\/2/)
  expect(await text(ui, /#824 Show runs/)).toMatch(/handoff 1s/)
  expect(await text(ui, /● review ●●● 2s → ● handoff 1s|✔ review ●●● 2s → ● handoff 1s/)).toBeDefined()
  await ui.unmount()
})

test('a long agent call with a live heartbeat is never stopped', async ($, on) => {
  await start($, on, f => {
    f.now = at('12:10:00') // run.json last written half an hour ago
    f.files['824.review-spec.log'] = f.now - 3000 // but the reviewer's log still moves
  })
  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  const header = await text(band, /agent-loop/)
  expect(header).toMatch(/ running ·/)
  expect(header).not.toMatch(/stopped|quiet/)
  await band.unmount()
})

test('a live run with nothing written for 10 minutes is quiet, not stopped', async ($, on) => {
  await start($, on, f => {
    f.now = at('12:00:00')
  })
  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  expect(await text(band, /agent-loop/)).toMatch(/quiet for 20m \(agents may still be working\)/)
  await band.unmount()
})

test('a stale heartbeat and a dead runner read as stopped, with the resume command', async ($, on) => {
  await start($, on, f => {
    f.beatAgeMs = 60_000
    f.pidAlive = false
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/stopped · resume: agentloop.py run --resume 20261027-113232 --detach/)
  expect(await text(ui, /#824 Show runs/)).toMatch(/stopped at review-spec/) // no agent counts up in a dead run
  await ui.unmount()
})

test('a stale heartbeat alone is not enough: a live runner is still running', async ($, on) => {
  await start($, on, f => {
    f.beatAgeMs = null // a runner from before the heartbeat
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· running ·/)
  await ui.unmount()
})

test('a finished run says when and how it ended', async ($, on) => {
  await start($, on, f => {
    f.finished = '2026-10-27T11:39:59'
    f.tickets['824'] = { ...f.tickets['824'], stage: 'done', status: 'needs-human', why: 'still failing review after 2 fix round(s)' }
    f.tickets['827'] = { ...f.tickets['827'], stage: 'done', status: 'deferred', why: 'waits on #824, which did not finish ready' }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/finished 11:39 · 1 ready · 1 needs you · 2 deferred · 7m27s/)
  await ui.unmount()
})

test('an agent call that failed is not shown as running', async ($, on) => {
  await start($, on, f => {
    f.log.push('2026-10-27T11:39:59 #824 review-spec failed: codex timed out after 30 min')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const busy = await text(ui, /#824 Show runs/)
  expect(busy).toMatch(/review-correctness 2s/)
  expect(busy).not.toMatch(/review-spec/)
  await ui.unmount()
})

test('a finished review round says what it found', async ($, on) => {
  await start($, on, f => {
    Object.assign(f.files, {
      '825.review-spec.prompt.md': at('11:36:01'),
      '825.review-spec.json': at('11:37:00'),
      '825.verify-1.prompt.md': at('11:37:01'),
      '825.verify-1.json': at('11:37:30'),
      '825.round0.json': at('11:37:30'),
    })
    f.contents['825.round0.json'] = JSON.stringify({
      findings: [{ severity: 'major' }, { severity: 'minor' }, { severity: 'minor' }],
      refuted: [{ severity: 'blocker' }],
    })
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /✔ review ●● 1m29s/)).toMatch(/✔ review ●● 1m29s \(1 major, 2 minor\)/) // refuted ones are not counted
  await ui.unmount()
})

test('when the run has ended, an agent that never answered is not shown running', async ($, on) => {
  await start($, on, f => {
    f.finished = '2026-10-27T11:39:59'
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /review ●○○/)).toMatch(/✖ review ●○○/)
  expect(await text(ui, /#824 Show runs/)).not.toMatch(/review-spec \d/)
  await ui.unmount()
})

test('a run that has just started is not stopped before its first heartbeat', async ($, on) => {
  await start($, on, f => {
    f.now = at('11:32:40') // eight seconds after it was created
    f.beatAgeMs = null
    f.pidAlive = false // and its pid not written yet
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/· running ·/)
  await ui.unmount()
})

test('without a run the pane says so', async ($, on) => {
  on('session.root', () => ({ value: '/elsewhere' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: 'not a git repository', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.exists', () => ({ value: false }))
  on('clock.now', () => ({ value: START }))
  on('clock.every', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'agent-loop-panel' } }))
  on('ui.status', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/elsewhere', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('No agent-loop run in this project yet.')
  await ui.unmount()
})

test('the band above the prompt shows the run, one line per ticket', async ($, on) => {
  await start($, on)
  const band = await $.ui.mount({ ...BAND(8), surface: 'terminal' })
  expect(await text(band, /agent-loop/)).toMatch(/running · 7m28s · Plan 3\/4  Build 2\/2  Review 1\/2  Handoff 1\/2/)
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
  on('command.register', () => ({ value: { command: 'agent-loop-panel' } }))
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

// --- what each agent is doing (PNL-4) -------------------------------------------------------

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

test('a running claude agent shows its model, latest tool call and how full its context is', async ($, on) => {
  await start($, on, f => {
    f.files['824.review-spec.log'] = at('11:39:59')
    f.contents['824.review-spec.log'] = CLAUDE_LOG
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /● review-spec · /)).toMatch(/review-spec · claude claude-opus-5-5 · 2s · Bash pytest -k runs -q · ctx ▓▓▓░░ 62%$/)
  await ui.unmount()
})

test('a log caught empty, just created, is read again once the agent writes to it', async ($, on) => {
  const clock = await start($, on, f => {
    f.files['824.review-spec.log'] = at('11:39:59')
    f.contents['824.review-spec.log'] = ''
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /● review-spec · /)).toMatch(/review-spec · codex · 2s$/) // nothing yet: the run's review tool
  fx.contents['824.review-spec.log'] = CLAUDE_LOG
  fx.files['824.review-spec.log'] = at('11:40:01')
  await clock.advance(1000)
  expect(await text(ui, /● review-spec · /)).toMatch(/review-spec · claude claude-opus-5-5 · 3s · Bash pytest -k runs -q/)
  await ui.unmount()
})

test('an agent whose stream says nothing readable still shows its tool and time', async ($, on) => {
  await start($, on, f => {
    f.files['824.review-correctness.log'] = at('11:39:59')
    f.contents['824.review-correctness.log'] = '$ codex exec -C /w/824 --json\n--- stdout\nWARNING: not an event\n{"half": \n'
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /● review-correctness · /)).toMatch(/review-correctness · codex · 2s$/) // from the log's header
  expect(await text(ui, /● review-spec · /)).toMatch(/review-spec · codex · 2s$/) // no log yet: the run's review tool
  await ui.unmount()
})

test('the header totals what the finished agents reported, and each step shows its own', async ($, on) => {
  await start($, on, f => {
    f.contents['824.plan.json'] = JSON.stringify({
      files: ['runs.ts', 'api.ts', 'runs.test.ts'],
      usage: { tool: 'claude', model: 'claude-opus-5-5', inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 19000, costUsd: 0.05, contextWindow: 1000000 },
    })
    f.contents['824.implement.json'] = JSON.stringify({ usage: { tool: 'claude', inputTokens: 30000, outputTokens: 10000, costUsd: 0.25 } })
    f.contents['825.implement.json'] = JSON.stringify({ usage: { tool: 'codex', inputTokens: 900, outputTokens: 100 } }) // codex reports no cost
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/7m28s · 62k tok · \$0\.30 · /)
  const strip824 = await text(ui, /✔ plan 1m08s/)
  expect(strip824).toMatch(/✔ plan 1m08s \(3 files · 21k tok · \$0\.05\)/)
  expect(strip824).toMatch(/✔ implement 4m19s \(40k tok · \$0\.25\)/)
  expect(await text(ui, /✔ implement 2m19s/)).toMatch(/\(1k tok\)$/)
  await ui.unmount()
})

test('a handoff that failed twice shows why, and the ticket points at resume', async ($, on) => {
  await start($, on, f => {
    f.tickets['824'] = {
      ...(f.tickets['824'] as object),
      stage: 'done',
      status: 'needs-human',
      why: 'the handoff step failed twice; `agentloop.py run --resume 20261027-113232` tries only the handoff again',
    }
    Object.assign(f.files, {
      '824.review-spec.json': at('11:39:59'),
      '824.review-correctness.json': at('11:39:59'),
      '824.handoff.prompt.md': at('11:40:00'),
      '824.handoff2.prompt.md': at('11:40:00'),
    })
    f.log.push('2026-10-27T11:40:00 #824 handoff failed: claude exited 1: overloaded', '2026-10-27T11:40:00 #824 handoff2 failed: claude exited 1: overloaded')
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /✖ #824/)).toMatch(/failed twice; `agentloop.py run --resume 20261027-113232` tries only the handoff again/)
  expect(await text(ui, /✖ handoff/)).toMatch(/✖ handoff 0s \(claude exited 1: overloaded\)/)
  await ui.unmount()
})

test('a huge last event does not hide the agent: the panel reads a longer tail', async ($, on) => {
  const big = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'x'.repeat(70 * 1024) }] } }
  await start($, on, f => {
    f.files['824.review-spec.log'] = at('11:39:59')
    f.contents['824.review-spec.log'] = CLAUDE_LOG + JSON.stringify(big) + '\n'
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /● review-spec · /)).toMatch(/Bash pytest -k runs -q/)
  await ui.unmount()
})

test('ten tickets with thirty agents read only the tails of their logs, and only when they grow', async ($, on) => {
  // 1 MB of events before the latest call: reading whole logs every second would be 30 MB a tick.
  const filler = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'y'.repeat(1000) }] } })
  const long = `$ claude -p --output-format stream-json\n--- stdout\n${`${filler}\n`.repeat(1000)}${JSON.stringify(claudeCall('Edit', { file_path: '/w/a.ts' }, 100004))}\n`
  const ids = Array.from({ length: 10 }, (_, i) => String(900 + i))
  const lenses = ['spec', 'correctness', 'standards']
  const clock = await start($, on, f => {
    f.tickets = Object.fromEntries(ids.map(id => [id, { ref: `#${id}`, name: `Ticket ${id}`, stage: 'review-spec' }]))
    f.files = { 'run.json': at('11:39:58'), 'log.txt': at('11:39:58') }
    f.contents = {}
    for (const id of ids) {
      for (const lens of lenses) {
        f.files[`${id}.review-${lens}.prompt.md`] = at('11:39:58')
        f.files[`${id}.review-${lens}.log`] = at('11:39:59')
        f.contents[`${id}.review-${lens}.log`] = long
      }
    }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /● review-standards · /)).toMatch(/Edit \/w\/a\.ts · ctx ▓░░░░ 10%/)

  const logReads = () => reads.filter(r => r.name.endsWith('.log'))
  expect(logReads().length).toBeGreaterThan(0)
  for (const r of logReads()) expect(r.length ?? Infinity).toBeLessThanOrEqual(64 * 1024)
  const before = logReads().length
  await clock.advance(1000) // nothing grew
  expect(logReads().length).toBe(before)
  await ui.unmount()
})

// --- keyboard and drill-down (PNL-5) ---------------------------------------------------------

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
  fx.tickets['824'] = { ...(fx.tickets['824'] as object), stage: 'handoff' }
  fx.files['824.review-spec.json'] = at('11:40:00')
  fx.files['824.review-correctness.json'] = at('11:40:00')
  fx.files['824.handoff.prompt.md'] = at('11:40:01')
  fx.files['run.json'] = at('11:40:01')
  await clock.advance(1000)
  expect(await text(ui, /#824 Show runs/)).toMatch(/handoff/) // the run moved on…
  expect((await pointed(ui))[0]).toMatch(/#825/) // …and the focus stayed on #825, though rows above it changed
  await ui.unmount()
})

// #824 with a plan, a first review that found things (one refuted), a fix round and a handoff.
function reviewed(f: Fixture) {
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
    f.files['824.review-spec.log'] = at('11:39:59')
    f.contents['824.review-spec.log'] = CLAUDE_LOG
    f.contents['824.implement.json'] = JSON.stringify({ usage: { tool: 'claude', inputTokens: 30000, outputTokens: 10000, costUsd: 0.25 } })
  })
  const width = async (cols: number) => {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: cols }, surface: 'terminal' })
    const got = { strip: (await text(ui, /✔ implement/)) ?? '', agent: (await text(ui, /● review-spec · /)) ?? '' }
    await ui.unmount()
    return got
  }
  let got = await width(160)
  expect(got.strip).toMatch(/implement 4m19s \(40k tok · \$0\.25\)/)
  expect(got.agent).toMatch(/claude claude-opus-5-5 · .* · ctx ▓▓▓░░ 62%/)
  got = await width(105)
  expect(got.strip).toMatch(/implement 4m19s \(40k tok\)/)
  got = await width(95)
  expect(got.strip).toMatch(/implement 4m19s → /)
  expect(got.agent).toMatch(/ctx/)
  got = await width(85)
  expect(got.agent).not.toMatch(/ctx/)
  expect(got.agent).toMatch(/claude-opus-5-5/)
  got = await width(75)
  expect(got.agent).toMatch(/review-spec · claude · 2s · Bash pytest/)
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
    f.beatAgeMs = 60_000
    f.pidAlive = false
  })
  await clock.advance(5000)
  expect(opens).toBe(0) // stopped: nothing started
  fx.beatAgeMs = 1000
  fx.pidAlive = true // run --resume
  await clock.advance(5000)
  expect(opens).toBe(1)
})

// --- actions, the one-line band, and the factory screens (PNL-7, PNL-8, PNL-9) ----------------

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
    f.beatAgeMs = 60_000
    f.pidAlive = false
    f.tickets['824'] = { ref: '#824', name: 'Show runs without reading their payload', stage: 'handoff', why: 'handoff failed: checks', risk: 'high' }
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
    f.planOnly = true
    f.finished = '2026-10-27T11:39:00'
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-build' })
  await ui.press({ key: 'key-build' })
  expect(cli).toEqual([['run', '--resume', '20261027-113232', '--build', '--detach']])
  await ui.unmount()
})

test('mark ready confirms, then marks the ticket', async ($, on) => {
  await start($, on, f => {
    f.tickets['824'] = { ref: '#824', name: 'Show runs without reading their payload', stage: 'done', status: 'needs-human', why: 'a reviewer disagreed' }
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
  expect(prompts).toEqual(['ship #825'])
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
    f.tickets['827'] = { ref: '#827', name: 'Archive runs', stage: 'stopped', status: 'stopped', why: 'the run was stopped' }
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /#827/)).toMatch(/■ #827 Archive runs/)
  expect(await text(ui, /#827/)).toMatch(/the run was stopped/)
  await ui.unmount()
})

test('one row of band is a single line, and it warns when a ticket needs you', async ($, on) => {
  await start($, on, f => {
    f.tickets['826'] = { ref: '#826', name: 'Export runs', stage: 'done', status: 'needs-human', why: 'overlaps #824 on runs.ts' }
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await text(band, /agent-loop/)
  expect(line).toMatch(/▓▓▓░░ 10\/16 · #824 review-correctness · 1 needs you · 7m28s/)
  expect(line).not.toMatch(/#825/)
  expect((await band.find({ type: 'Text', text: /agent-loop/ }))?.props.color).toBe('warning')
  await band.unmount()
})

test('one row of band for a plain running run is in the running colour', async ($, on) => {
  await start($, on)
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect(await text(band, /agent-loop/)).not.toMatch(/needs you|quiet|stopped|finished/)
  expect((await band.find({ type: 'Text', text: /agent-loop/ }))?.props.color).toBe('suggestion')
  await band.unmount()
})

test('a ticket that comes to need you, and a run that finishes, are notified once each', async ($, on) => {
  const clock = await start($, on)
  expect(notes).toEqual([])
  fx.tickets['826'] = { ref: '#826', name: 'Export runs', stage: 'done', status: 'needs-human', why: 'overlaps #824 on runs.ts' }
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  fx.finished = '2026-10-27T11:41:00'
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you', 'Run 20261027-113232 finished · 1 ready · 1 needs you'])
  await clock.advance(5000)
  expect(notes).toHaveLength(2)
})

test('a ticket that already needs you when the session starts is not announced', async ($, on) => {
  await start($, on, f => {
    f.tickets['826'] = { ref: '#826', name: 'Export runs', stage: 'done', status: 'needs-human', why: 'overlaps #824 on runs.ts' }
  })
  expect(notes).toEqual([])
})

test('the time left is the longest open ticket, from the median stage durations', async ($, on) => {
  await start($, on, f => {
    const base = Date.parse('2026-10-26T10:00:00Z')
    const file = (name: string, ms: number) => ({ name, mtimeMs: base + ms })
    f.history = [
      {
        id: '20261026-100000',
        started: '2026-10-26T10:00:00',
        finished: '2026-10-26T11:00:00',
        mtimeMs: base,
        files: [
          file('9.plan.prompt.md', 0),
          file('9.plan.json', 60_000),
          file('9.implement.prompt.md', 60_000),
          file('9.implement.json', 180_000),
          file('9.review-spec.prompt.md', 180_000),
          file('9.review-spec.json', 360_000),
          file('9.handoff.prompt.md', 360_000),
          file('9.handoff.json', 390_000),
        ],
      },
    ]
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await text(ui, /run 20261027-113232/)).toMatch(/~6m30s left/)
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect(await text(band, /agent-loop/)).toMatch(/~6m30s left/)
  await ui.unmount()
  await band.unmount()
})

test('a finished run older than half an hour leaves the band', async ($, on) => {
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine band</Text>
  })
  await start($, on, f => {
    f.finished = '2026-10-27T11:00:00'
    f.now = at('12:00:00')
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect((await band.find({ type: 'Text' }))?.text).toBe('engine band')
  await band.unmount()
})

const NEEDS_826 = { ref: '#826', name: 'Export runs', stage: 'done', status: 'needs-human', why: 'overlaps #824 on runs.ts' }
const bandLine = async (band: any) => (await band.find({ type: 'Text', text: /agent-loop/ })) as { text: string; props: Record<string, unknown> } | undefined

test('one row of band for a finished run says finished and what it came to, with no empty field', async ($, on) => {
  await start($, on, f => {
    f.finished = '2026-10-27T11:39:59'
    f.tickets['824'] = { ...f.tickets['824'], stage: 'done', status: 'needs-human', why: 'still failing review after 2 fix round(s)' }
    f.tickets['827'] = { ...f.tickets['827'], stage: 'done', status: 'deferred', why: 'waits on #824, which did not finish ready' }
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/^agent-loop ▓+░* \d+\/\d+ · finished · 1 ready · 1 needs you · 2 deferred · 7m27s$/)
  expect(line?.text).not.toMatch(/·\s+·/)
  expect(line?.props.color).toBe('warning') // a ticket needs the person
  await band.unmount()
})

test('one row of band names a quiet run in the warning colour', async ($, on) => {
  await start($, on, f => {
    f.now = at('12:00:00')
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/ · quiet for 20m · /)
  expect(line?.text).not.toMatch(/agents may still be working/)
  expect(line?.props.color).toBe('warning')
  await band.unmount()
})

test('one row of band names a stopped run and how to resume it, in the error colour', async ($, on) => {
  await start($, on, f => {
    f.beatAgeMs = 60_000
    f.pidAlive = false
    f.tickets['826'] = NEEDS_826 // stopped wins over needs-you: error, not warning
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/ · stopped · 1 needs you · [0-9hms]+ · resume: agentloop\.py run --resume 20261027-113232 --detach$/) // needs-you before the long hint, which is cut first
  expect(line?.text).not.toMatch(/left/) // a stopped run is not moving: no time left
  expect(line?.props.color).toBe('error')
  await band.unmount()
})

test('a narrow one-line band puts the state and needs-you first, so the time left is cut first', async ($, on) => {
  await start($, on, f => {
    f.now = at('12:00:00')
    f.tickets['826'] = NEEDS_826
    const base = Date.parse('2026-10-26T10:00:00Z')
    const file = (name: string, ms: number) => ({ name, mtimeMs: base + ms })
    f.history = [
      {
        id: '20261026-100000',
        started: '2026-10-26T10:00:00',
        finished: '2026-10-26T11:00:00',
        mtimeMs: base,
        files: [
          file('9.plan.prompt.md', 0),
          file('9.plan.json', 60_000),
          file('9.implement.prompt.md', 60_000),
          file('9.implement.json', 180_000),
          file('9.review-spec.prompt.md', 180_000),
          file('9.review-spec.json', 360_000),
          file('9.handoff.prompt.md', 360_000),
          file('9.handoff.json', 390_000),
        ],
      },
    ]
  })
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  const line = await bandLine(band)
  expect(line?.text).toMatch(/^agent-loop ▓+░* \d+\/\d+ · quiet for 20m · 1 needs you · 27m28s · ~\S+ left$/)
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
      },
    ]
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-place-runs' })
  await ui.press({ key: 'r:20261027-100000' })
  expect(await text(ui, /run 20261027-100000/)).toMatch(/finished/)
  const band = await $.ui.mount({ ...BAND(1), surface: 'terminal' })
  expect((await bandLine(band))?.text).toMatch(/#824 review-correctness/)
  fx.tickets['826'] = NEEDS_826
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  expect(await text(ui, /run 20261027-100000/)).toMatch(/finished/) // the pane still shows the past run
  expect((await bandLine(band))?.text).toMatch(/1 needs you/)
  await band.unmount()
  await ui.unmount()
})

test('a reload repeats no announcement, and announces what changed while it reloaded', async ($, on) => {
  const clock = await start($, on)
  fx.tickets['826'] = NEEDS_826 // happens while the panel reloads: no tick sees it
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  expect(notes).toEqual(['#826 needs you'])
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  fx.finished = '2026-10-27T11:41:00'
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  expect(notes).toEqual(['#826 needs you', 'Run 20261027-113232 finished · 1 ready · 1 needs you'])
})

test('a run that starts while the session watches announces a ticket that needs you at once', async ($, on) => {
  const clock = await start($, on, f => {
    f.hasRun = false
  })
  fx.hasRun = true
  fx.tickets['826'] = NEEDS_826
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you'])
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you'])
})

test('a refresh that finds no run for a moment does not announce the same tickets again', async ($, on) => {
  const clock = await start($, on)
  fx.tickets['826'] = NEEDS_826
  await clock.advance(1000)
  expect(notes).toEqual(['#826 needs you'])
  fx.hasRun = false // the run folder could not be read, once
  await clock.advance(5000)
  fx.hasRun = true
  await clock.advance(5000)
  await clock.advance(5000)
  expect(notes).toEqual(['#826 needs you'])
})
