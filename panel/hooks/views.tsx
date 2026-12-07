import type { ElementTable, UiPressArgument } from 'claude-code'

import type { AgentCall, BoardColumn, Detail, Factory, FeedLine, Finding, Liveness, Nav, NavItem, PhaseCount, Place, RunningAgent, Snapshot, Step, TicketRow, Usage } from '../types'

import { agentKey, boardKey, keysFor, kindOf, PLACES, PROMPT_LINES, runKey, screen, shipKey, shown, ticketKey, top } from './nav'

// The views: pure functions of the snapshot, the navigation state and the opened item's detail.
// No reads here; presses call back into register.tsx through `Act`.

// 48s, 3m05s, 14m, 1h02m
export function short(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 10) return `${m}m${String(s % 60).padStart(2, '0')}s`
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}

// The run's elapsed time in the header: 7m28s, 36m20s, 1h02m
export function elapsed(s: Snapshot): string {
  const end = s.finishedMs ?? (s.liveness === 'stopped' ? s.lastChangeMs : s.nowMs)
  const sec = Math.max(0, Math.round((end - s.startedMs) / 1000))
  const m = Math.floor(sec / 60)
  if (m >= 60) return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
  return sec < 60 ? `${sec}s` : `${m}m${String(sec % 60).padStart(2, '0')}s`
}

// 840, 41k, 1.2M
export function tokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

export const cost = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`)

// The run's reported spend: "1.2M tok · $3.41". Empty before any agent reported.
export function spend(u: Usage): string {
  if (!u.agents) return ''
  return [`${tokens(u.tokens)} tok`, u.costUsd !== null ? cost(u.costUsd) : ''].filter(Boolean).join(' · ')
}

// A small bar of how full an agent's context is: "▓▓▓░░ 61%".
export function contextBar(pct: number): string {
  const cells = 5
  const full = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)))
  return `${'▓'.repeat(full)}${'░'.repeat(cells - full)} ${pct}%`
}

const clock = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export const livenessColor: Record<Liveness, string> = { running: 'suggestion', quiet: 'warning', stopped: 'error', finished: 'success' }

const needsText = (n: number) => (n ? `${n} need${n === 1 ? 's' : ''} you` : '')

// What the run came to: "1 ready · 1 needs you · 2 deferred", zero parts left out. The pane header,
// the band and the finished notification all say it this way.
export function countsText(s: Snapshot): string {
  const c = s.counts
  return [c.ready ? `${c.ready} ready` : '', needsText(c.needsHuman), c.deferred ? `${c.deferred} deferred` : ''].filter(Boolean).join(' · ')
}

const resumeHint = (s: Snapshot) => `stopped · resume: agentloop.py run --resume ${s.runId} --detach`

export function livenessLabel(s: Snapshot): string {
  if (s.liveness === 'running') return 'running'
  if (s.liveness === 'quiet') return `quiet for ${short(s.nowMs - s.lastChangeMs)} (agents may still be working)`
  if (s.liveness === 'stopped') return resumeHint(s)
  return [`finished${s.finishedMs ? ` ${clock(s.finishedMs)}` : ''}`, countsText(s)].filter(Boolean).join(' · ')
}

// The run's state in the one-line band, where it takes the busiest ticket's place: empty while it
// plainly runs.
function bandState(s: Snapshot): string {
  if (s.liveness === 'quiet') return `quiet for ${short(s.nowMs - s.lastChangeMs)}`
  if (s.liveness === 'stopped') return 'stopped' // its resume command goes last on the line: it is cut first
  if (s.liveness === 'finished') return ['finished', countsText(s)].filter(Boolean).join(' · ')
  return ''
}

// The band's colour: error for a stopped run, warning while a ticket needs the person or the run
// is quiet, else the liveness colour.
function bandTone(s: Snapshot): string {
  if (s.liveness === 'stopped') return 'error'
  if (s.counts.needsHuman > 0 || s.liveness === 'quiet') return 'warning'
  return livenessColor[s.liveness]
}

export const icon = (t: TicketRow) =>
  t.status === 'stopped' ? '■' : t.status === 'ready' || t.status === 'planned' ? '✔' : t.status === 'needs-human' ? '✖' : t.status === 'deferred' ? '↷' : t.stage === 'waiting' ? '⏸' : '●'
export const tone = (t: TicketRow) =>
  t.status === 'stopped' ? 'warning' : t.status === 'ready' || t.status === 'planned' ? 'success' : t.status === 'needs-human' ? 'error' : t.status === 'deferred' || t.stage === 'waiting' ? 'warning' : 'suggestion'

// What the ticket is doing now: the agents running with how long, whom it waits for, or its outcome.
export function detail(t: TicketRow, s: Snapshot): string {
  let now: string
  if (t.phase === 'Done') now = t.why || t.status
  else if (t.stage === 'waiting') {
    const wait = t.steps.find(x => x.state === 'waiting')
    now = (t.why || 'waiting') + (wait ? ` · ${short(s.nowMs - wait.startMs)}` : '')
  } else if (t.running.length) now = t.running.map(a => `${a.label} ${short(s.nowMs - a.startMs)}`).join(', ')
  else now = s.liveness === 'stopped' ? `stopped at ${t.stage}` : t.stage
  return now + (t.diff ? ` · ${t.diff}` : '') + (t.rounds ? ` · ${t.rounds} fix round${t.rounds > 1 ? 's' : ''}` : '')
}

const glyph: Record<Step['state'], string> = { done: '✔', running: '●', waiting: '⏸', failed: '✖' }

// What a narrow pane leaves out, in this order: cost, tokens, the context bar, the model. Names
// truncate last. Widths are the pane body's columns.
export const DROP = { cost: 110, tokens: 100, context: 90, model: 80 } as const
const fits = (cols: number, what: keyof typeof DROP) => cols >= DROP[what]

// The ticket's strip: each step with its duration, the current one counting up.
export function strip(t: TicketRow, s: Snapshot, cols = Infinity): string {
  return t.steps
    .map(step => {
      const end = step.endMs ?? s.nowMs
      const marks = step.marks ? ` ${'●'.repeat(step.marks.done)}${'○'.repeat(step.marks.total - step.marks.done)}` : ''
      const name = step.note ? `${step.name} for ${step.note}` : step.name
      const about = [
        step.state === 'failed' ? step.reason : step.result,
        step.tokens && fits(cols, 'tokens') ? `${tokens(step.tokens)} tok` : '',
        step.costUsd !== undefined && fits(cols, 'cost') ? cost(step.costUsd) : '',
      ].filter(Boolean)
      return `${glyph[step.state]} ${name}${marks} ${short(end - step.startMs)}${about.length ? ` (${about.join(' · ')})` : ''}`
    })
    .join(' → ')
}

// One running agent under its ticket: label, tool and model, how long, what it does, its context.
export function agentLine(a: RunningAgent, s: Snapshot, cols = Infinity): string {
  const who = [a.tool, fits(cols, 'model') ? a.model : undefined].filter(Boolean).join(' ')
  let ctx = ''
  if (fits(cols, 'context')) {
    ctx = a.contextPct !== undefined ? `ctx ${contextBar(a.contextPct)}` : a.contextTokens !== undefined ? `ctx ${tokens(a.contextTokens)}` : ''
  }
  return [a.label, who, short(s.nowMs - a.startMs), a.action ?? '', ctx].filter(Boolean).join(' · ')
}

function miniBar(done: number, total: number): string {
  const cells = 5
  const full = total > 0 ? Math.max(0, Math.min(cells, Math.round((done / total) * cells))) : 0
  return `${'▓'.repeat(full)}${'░'.repeat(cells - full)} ${done}/${total}`
}

// The ticket that has been busy the longest, else the first that is not done.
function busiest(s: Snapshot): string {
  const running = s.tickets.filter(t => t.running.length)
  const t =
    [...running].sort((a, b) => Math.min(...a.running.map(r => r.startMs)) - Math.min(...b.running.map(r => r.startMs)))[0] ??
    s.tickets.find(x => x.phase !== 'Done')
  if (!t) return ''
  return `${t.ref} ${t.running[0]?.label ?? t.stage}`
}

function ticketLine(el: ElementTable, t: TicketRow, s: Snapshot, mark = '') {
  const { Text } = el
  return (
    <Text wrap="truncate-end">
      {mark && <Text color="suggestion">{mark}</Text>}
      <Text color={tone(t)}>{icon(t)} </Text>
      <Text bold>{t.ref}</Text>
      <Text> {t.name} </Text>
      <Text dimColor>· {detail(t, s)}</Text>
      {t.risk === 'high' && <Text color="warning"> · high risk</Text>}
    </Text>
  )
}

// The band above the prompt: a header line and one line per ticket, as many as fit. With one row,
// a single line in priority order, so the terminal cuts the end first: a stopped run's resume
// command, the time left, then the elapsed time.
// A field with no text is left out: separators never surround nothing.
export function band(el: ElementTable, s: Snapshot, maxRows: number) {
  const { Box, Text } = el
  const tone = bandTone(s)
  if (maxRows <= 1) {
    const fields = [
      miniBar(s.progress.done, s.progress.total),
      bandState(s) || busiest(s),
      s.liveness === 'finished' ? '' : needsText(s.counts.needsHuman), // a finished line already counts them
      elapsed(s),
      s.estimateMs ? `~${short(s.estimateMs)} left` : '',
      s.liveness === 'stopped' ? `resume: agentloop.py run --resume ${s.runId} --detach` : '',
    ]
    return (
      <Text wrap="truncate-end" color={tone}>
        <Text bold>agent-loop</Text>
        <Text color={tone}> {fields.filter(Boolean).join(' · ')}</Text>
      </Text>
    )
  }
  const rows = Math.max(1, maxRows - 1) // one for the header
  const shown = s.tickets.length > rows ? s.tickets.slice(0, rows - 1) : s.tickets
  const phases = s.phases.map(p => `${p.name} ${p.done}/${p.total}`).join('  ')
  return (
    <Box flexDirection="column">
      <Text wrap="truncate-end">
        <Text bold>agent-loop</Text>
        <Text color={tone}> {livenessLabel(s)}</Text>
        <Text dimColor> · {elapsed(s)} · {phases} · /agent-loop-panel for more</Text>
      </Text>
      {shown.map(t => ticketLine(el, t, s))}
      {shown.length < s.tickets.length && <Text dimColor>+{s.tickets.length - shown.length} more</Text>}
    </Box>
  )
}

// --- the pane: the run screen, a ticket, an agent; the key bar and the help overlay ---

// What the views call back into: register.tsx keeps the navigation state and does the work.
export type Act = {
  open: (item: NavItem, from: string) => void | Promise<void>
  move: (delta: number) => void | Promise<void>
  back: () => void | Promise<void>
  help: () => void | Promise<void>
  filter: () => void | Promise<void>
  setFilter: (value: string, done: boolean) => void | Promise<void>
  expand: () => void | Promise<void>
  copy: (text: string, e: UiPressArgument) => void | Promise<void>
  run: (id: string) => void | Promise<void>
  place: (place: Place) => void | Promise<void>
  select: (id?: string) => void | Promise<void>
  openRun: (id: string) => void | Promise<void>
}

export type PaneView = { nav: Nav; detail: Detail | null; cols: number; act: Act; factory: Factory | null; findings: string }

const POINTER = '▸ ' // marks the focused row, beside the surface's own highlight
const pointer = (nav: Nav, key: string) => (nav.focus[screen(nav)] === key ? POINTER : '  ')

function header(el: ElementTable, s: Snapshot) {
  const { Text } = el
  return (
    <Text wrap="truncate-end">
      <Text bold>run {s.runId}</Text>
      <Text color={livenessColor[s.liveness]}> · {livenessLabel(s)}</Text>
      <Text dimColor>
        {' '}
        · {elapsed(s)}
        {s.estimateMs ? ` · ~${short(s.estimateMs)} left` : ''}
        {spend(s.usage) ? ` · ${spend(s.usage)}` : ''}
        {s.tools ? ` · ${s.tools}` : ''}
      </Text>
    </Text>
  )
}

// Where the person is: run › ticket › agent.
function trail(el: ElementTable, s: Snapshot, nav: Nav) {
  const { Text } = el
  const item = top(nav)
  if (!item) return null
  const t = s.tickets.find(x => x.id === item.id)
  const parts = [`run ${s.runId}`, `${t?.ref ?? item.id} ${t?.name ?? ''}`.trim(), ...(item.kind === 'agent' ? [item.label] : [])]
  return (
    <Text dimColor wrap="truncate-end">
      {parts.join(' › ')}
    </Text>
  )
}

// A finished phase is green. The phase a ticket is in right now is blue, and when nothing in it
// has finished yet the bar runs, so an empty 0/1 does not look idle. A stopped run stays still.
export function phaseMark(p: PhaseCount, s: { liveness: Liveness; tickets: { phase: TicketRow['phase'] }[] }): { color?: 'success' | 'suggestion'; value?: number } {
  const isDone = p.total > 0 && p.done === p.total
  const live = s.liveness === 'running' || s.liveness === 'quiet'
  const isActive = !isDone && live && s.tickets.some(t => t.phase === p.name)
  return {
    ...(isDone ? { color: 'success' as const } : isActive ? { color: 'suggestion' as const } : {}),
    ...(isActive && p.done === 0 ? {} : { value: p.done }),
  }
}

function runScreen(el: ElementTable, s: Snapshot, v: PaneView) {
  const { Box, Text, Progress, Button } = el
  const { nav, act, cols } = v
  const tickets = shown(s, nav)
  return (
    <Box flexDirection="column">
      <Progress label="Run" value={s.progress.done} max={s.progress.total || 1} valueText={`${s.progress.done}/${s.progress.total} steps`} />
      <Box flexDirection="row" marginTop={1}>
        <Box flexDirection="column" width={30} borderStyle="round" borderDimColor paddingX={1}>
          <Text bold>Phases</Text>
          {s.phases.map(p => {
            const mark = phaseMark(p, s)
            return <Progress label={p.name} max={p.total || 1} valueText={`${p.done}/${p.total}`} {...mark} />
          })}
        </Box>
        <Box flexDirection="column" flexGrow={1} borderStyle="round" borderDimColor paddingX={1}>
          <Text bold>
            Tickets · {nav.filter ? `${tickets.length} of ${s.tickets.length} matching “${nav.filter}”` : s.tickets.length}
          </Text>
          {tickets.length === 0 && <Text dimColor>No ticket matches “{nav.filter}”. Esc clears the filter.</Text>}
          {tickets.map(t => {
            const key = ticketKey(t.id)
            return (
              <Box flexDirection="column">
                <Button key={key} plain onPress={() => act.open({ kind: 'ticket', id: t.id }, key)}>
                  {ticketLine(el, t, s, pointer(nav, key))}
                </Button>
                {t.steps.length > 0 && (
                  <Text dimColor wrap="truncate-end">
                    {'    '}
                    {strip(t, s, cols)}
                  </Text>
                )}
                {t.running.map((a, i) => {
                  const akey = agentKey(t.id, a.label)
                  return (
                    <Button key={akey} plain onPress={() => act.open({ kind: 'agent', id: t.id, label: a.label }, akey)}>
                      <Text wrap="truncate-end">
                        <Text color="suggestion">{pointer(nav, akey)}</Text>
                        <Text dimColor>{i === t.running.length - 1 ? '  └ ' : '  ├ '}</Text>
                        <Text color="suggestion">● </Text>
                        <Text>{agentLine(a, s, cols)}</Text>
                      </Text>
                    </Button>
                  )
                })}
              </Box>
            )
          })}
        </Box>
      </Box>
      {s.log.map(line => (
        <Text dimColor wrap="truncate-end">
          {line}
        </Text>
      ))}
    </Box>
  )
}

const callGlyph: Record<AgentCall['state'], string> = { done: '✔', running: '●', failed: '✖' }
const callTone: Record<AgentCall['state'], string> = { done: 'success', running: 'suggestion', failed: 'error' }
const severityTone: Record<string, string> = { blocker: 'error', major: 'warning', minor: 'inactive' }

function findingLine(el: ElementTable, f: Finding) {
  const { Text } = el
  const where = f.file ? `${f.file}${f.line !== null ? `:${f.line}` : ''} ` : ''
  const tag = f.refuted ? ' · refuted' : f.verified ? ' · confirmed' : ''
  return (
    <Text wrap="wrap" dimColor={f.refuted} strikethrough={f.refuted}>
      <Text color={severityTone[f.severity] ?? 'inactive'}>  {f.severity}</Text>
      <Text dimColor>{f.lens ? ` (${f.lens}${tag})` : tag}</Text>
      <Text> {where}</Text>
      <Text>{f.issue}</Text>
    </Text>
  )
}

function copyRow(el: ElementTable, label: string, value: string, hotkey: string, act: Act) {
  const { Text, Button, Box } = el
  if (!value) return null
  return (
    <Box flexDirection="row">
      <Text wrap="truncate-end">
        <Text dimColor>{label} </Text>
        <Text>{value} </Text>
      </Text>
      <Button key={`copy-${label}`} label={`copy`} hotkey={hotkey} plain dimColor onPress={e => act.copy(value, e)} />
    </Box>
  )
}

// A ticket: its strip, plan, agents (each opens), review rounds and fixes, diff, where it lives,
// and its handoff note.
function ticketScreen(el: ElementTable, s: Snapshot, v: PaneView) {
  const { Box, Text, Button, Markdown, Code } = el
  const { nav, act, cols } = v
  const item = top(nav) as NavItem
  const t = s.tickets.find(x => x.id === item.id)
  const d = v.detail?.kind === 'ticket' && v.detail.id === item.id ? v.detail : null
  if (!t) return <Text dimColor>This ticket is not in run {s.runId}.</Text>
  return (
    <Box flexDirection="column">
      {ticketLine(el, t, s)}
      {t.steps.length > 0 && <Text dimColor wrap="wrap">{strip(t, s, cols)}</Text>}
      {!d && <Text dimColor>Reading the ticket…</Text>}
      {d && (
        <Box flexDirection="column">
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Plan</Text>
            {d.plan ? (
              <Box flexDirection="column">
                {d.plan.summary && <Text wrap="wrap">{d.plan.summary}</Text>}
                {d.plan.files.length > 0 && <Text dimColor wrap="wrap">{d.plan.files.length} file{d.plan.files.length === 1 ? '' : 's'}: {d.plan.files.join(', ')}</Text>}
              </Box>
            ) : (
              <Text dimColor>No plan yet.</Text>
            )}
          </Box>
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Agents · {d.agents.length}</Text>
            {d.agents.map(a => {
              const key = agentKey(d.id, a.label)
              const took = short((a.endMs ?? s.nowMs) - a.startMs)
              return (
                <Button key={key} plain onPress={() => act.open({ kind: 'agent', id: d.id, label: a.label }, key)}>
                  <Text wrap="truncate-end">
                    <Text color="suggestion">{pointer(nav, key)}</Text>
                    <Text color={callTone[a.state]}>{callGlyph[a.state]} </Text>
                    <Text>{a.label}</Text>
                    <Text dimColor> · {a.state === 'running' ? `running ${took}` : a.state === 'failed' ? 'failed' : took}</Text>
                  </Text>
                </Button>
              )
            })}
          </Box>
          {d.rounds.map(r => {
            const live = r.findings.filter(f => !f.refuted)
            const by = ['blocker', 'major', 'minor'].map(sev => [sev, live.filter(f => f.severity === sev).length] as const).filter(([, n]) => n)
            const sorted = [...r.findings].sort((a, b) => Number(a.refuted) - Number(b.refuted) || ['blocker', 'major', 'minor'].indexOf(a.severity) - ['blocker', 'major', 'minor'].indexOf(b.severity))
            return (
              <Box flexDirection="column" marginTop={1}>
                <Text bold>
                  Review {r.round ? r.round + 1 : ''}
                  <Text dimColor> · {by.length ? by.map(([sev, n]) => `${n} ${sev}`).join(', ') : 'no findings'}</Text>
                </Text>
                {sorted.map(f => findingLine(el, f))}
                {r.fix && (
                  <Text wrap="wrap">
                    <Text color="suggestion">  → {r.fix.label.replace(/^fix/, 'fix ')}: </Text>
                    <Text>{r.fix.summary}</Text>
                  </Text>
                )}
              </Box>
            )
          })}
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Change{d.base ? <Text dimColor> · against {d.base}</Text> : ''}</Text>
            {d.diffStat ? <Code source={d.diffStat} wrap="truncate-end" /> : <Text dimColor>No change yet.</Text>}
            {copyRow(el, 'branch', d.branch, 'b', act)}
            {copyRow(el, 'worktree', d.worktree, 'w', act)}
            {copyRow(el, 'commit', d.commit, 'c', act)}
          </Box>
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Handoff note</Text>
            {d.handoff ? <Markdown key="handoff" text={d.handoff} /> : <Text dimColor>Not handed off yet.</Text>}
          </Box>
        </Box>
      )}
    </Box>
  )
}

const feedGlyph: Record<FeedLine['kind'], string> = { tool: '⚙', text: '›', result: '✔' }

// One agent call: who, how long and what it cost; what it did (live); its answer; its prompt.
function agentScreen(el: ElementTable, s: Snapshot, v: PaneView) {
  const { Box, Text, Code } = el
  const { nav } = v
  const item = top(nav) as Extract<NavItem, { kind: 'agent' }>
  const d = v.detail?.kind === 'agent' && v.detail.id === item.id && v.detail.label === item.label ? v.detail : null
  if (!d) return <Text dimColor>Reading the agent…</Text>
  const took = short((d.endMs ?? s.nowMs) - d.startMs)
  const facts = [
    [d.tool, d.model].filter(Boolean).join(' '),
    d.state === 'running' ? `running ${took}` : d.state === 'failed' ? `failed after ${took}` : `done in ${d.usage?.durationMs ? short(d.usage.durationMs) : took}`,
    d.usage?.tokens ? `${tokens(d.usage.tokens)} tok` : '',
    d.usage?.costUsd !== undefined ? cost(d.usage.costUsd) : '',
    d.usage?.exitCode !== undefined ? `exit ${d.usage.exitCode}` : '',
  ].filter(Boolean)
  const promptShown = nav.expanded ? d.prompt : d.prompt.split('\n').slice(0, PROMPT_LINES).join('\n')
  const shownLines = Math.min(d.promptLines, nav.expanded ? d.prompt.split('\n').length : PROMPT_LINES)
  return (
    <Box flexDirection="column">
      <Text wrap="truncate-end">
        <Text color={callTone[d.state]}>{callGlyph[d.state]} </Text>
        <Text bold>
          {d.ref} {d.label}
        </Text>
        <Text dimColor> · {facts.join(' · ')}</Text>
      </Text>
      {d.reason && <Text color="error">failed: {d.reason}</Text>}
      <Box flexDirection="column" marginTop={1}>
        <Text bold>Activity{d.state === 'running' ? ' · live' : ''}</Text>
        {d.feed.length === 0 && <Text dimColor>{d.tool ? 'Nothing streamed yet.' : 'This tool streams nothing the panel can read.'}</Text>}
        {d.feed.map(line => (
          <Text wrap="truncate-end" dimColor={line.kind === 'text'}>
            <Text color={line.kind === 'result' ? 'success' : 'suggestion'}>{feedGlyph[line.kind]} </Text>
            {line.text}
          </Text>
        ))}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text bold>Answer</Text>
        {d.answer ? <Code source={d.answer} language="json" wrap="wrap" /> : <Text dimColor>{d.state === 'running' ? 'Not answered yet.' : 'No answer.'}</Text>}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        <Text bold>
          Prompt
          <Text dimColor>
            {' '}
            · {shownLines < d.promptLines ? `first ${shownLines} of ${d.promptLines} lines · p shows all` : `${d.promptLines} lines`}
          </Text>
        </Text>
        <Code source={promptShown} language="markdown" wrap="wrap" />
      </Box>
    </Box>
  )
}

// The keys that work here, as Buttons where they have a hotkey: what the help lists, too.
function keyBar(el: ElementTable, s: Snapshot, v: PaneView) {
  const { Box, Button, Text } = el
  const keys = keysFor(v.nav, v.detail, s, v.factory).filter(k => k.hotkey && !k.inline)
  const run: Record<string, () => void | Promise<void>> = {
    down: () => v.act.move(1),
    up: () => v.act.move(-1),
    back: () => v.act.back(),
    filter: () => v.act.filter(),
    help: () => v.act.help(),
    expand: () => v.act.expand(),
    select: () => v.act.select(),
  }
  for (const p of PLACES) run[`place-${p.place}`] = () => v.act.place(p.place)
  const enter = v.nav.place === 'board' || v.nav.place === 'ship' ? 'enter select' : v.nav.place === 'runs' ? 'enter open' : kindOf(v.nav) === 'agent' ? '' : 'enter open'
  return (
    <Box flexDirection="row" gap={2} marginTop={1}>
      {keys.map(k => (
        // while the filter field is open its letters are the person's text, not hotkeys
        <Button
          key={`key-${k.id}`}
          label={v.nav.filtering ? `${k.hotkey} ${k.label}` : k.label}
          {...(v.nav.filtering ? {} : { hotkey: k.hotkey })}
          plain
          dimColor
          onPress={() => {
            const own = run[k.id]
            return own ? own() : v.act.run(k.id)
          }}
        />
      ))}
      {enter && <Text dimColor>{enter}</Text>}
    </Box>
  )
}

function helpBox(el: ElementTable, s: Snapshot, v: PaneView) {
  const { Box, Text } = el
  const keys = keysFor(v.nav, v.detail, s, v.factory)
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} marginBottom={1}>
      <Text bold>Keys · {v.nav.place === 'run' ? kindOf(v.nav) : v.nav.place}</Text>
      {keys.map(k => (
        <Text>
          <Text color="suggestion">{k.keys.padEnd(10)}</Text>
          <Text>{k.label}</Text>
        </Text>
      ))}
    </Box>
  )
}

const COLUMN_ORDER: BoardColumn[] = ['Ready', 'Blocked', 'In a run', 'Needs you', 'Ready to ship']

function factoryScreens(el: ElementTable, _s: Snapshot, v: PaneView) {
  const { Box, Text, Button } = el
  const { nav, act, factory } = v
  if (!factory) return <Text dimColor>Reading the board…</Text>
  if (nav.place === 'board') {
    return (
      <Box flexDirection="column">
        {COLUMN_ORDER.map(column => {
          const cards = factory.board.filter(c => c.column === column)
          if (!cards.length) return null
          return (
            <Box flexDirection="column" marginTop={1}>
              <Text bold>
                {column} <Text dimColor>{cards.length}</Text>
              </Text>
              {cards.map(c => {
                const key = boardKey(c.id)
                const marked = nav.selected.includes(c.id)
                return (
                  <Button key={key} plain onPress={() => act.select(c.id)}>
                    <Text wrap="truncate-end">
                      <Text color="suggestion">{pointer(nav, key)}</Text>
                      <Text>{marked ? '● ' : '  '}</Text>
                      <Text bold>{c.ref}</Text>
                      <Text> {c.name}</Text>
                      {c.reason && <Text dimColor> · {c.reason}</Text>}
                    </Text>
                  </Button>
                )
              })}
            </Box>
          )
        })}
        {factory.board.length === 0 && <Text dimColor>The board is empty.</Text>}
      </Box>
    )
  }
  if (nav.place === 'runs') {
    return (
      <Box flexDirection="column">
        {factory.runs.map(r => {
          const cost = r.costUsd !== null ? ` · ${r.costUsd < 0.01 && r.costUsd > 0 ? '<$0.01' : `$${r.costUsd.toFixed(2)}`}` : ''
          return (
            <Button key={runKey(r.id)} plain onPress={() => act.openRun(r.id)}>
              <Text wrap="truncate-end">
                <Text color="suggestion">{pointer(nav, runKey(r.id))}</Text>
                <Text bold>{r.id}</Text>
                <Text color={r.outcome === 'running' ? 'suggestion' : r.outcome === 'stopped' ? 'error' : 'success'}> {r.outcome}</Text>
                <Text dimColor>
                  {' '}
                  · {short(r.durationMs)} · {r.tickets} tickets · {r.ready} ready{r.needsYou ? ` · ${r.needsYou} need you` : ''}
                  {cost}
                </Text>
              </Text>
            </Button>
          )
        })}
        {factory.runs.length === 0 && <Text dimColor>No runs yet.</Text>}
      </Box>
    )
  }
  const ready = factory.ship.filter(t => t.status === 'ready')
  const shipped = factory.ship.filter(t => t.status === 'shipped')
  return (
    <Box flexDirection="column">
      <Text bold>Ready to ship · {ready.length}</Text>
      {ready.map(t => {
        const key = shipKey(t.id)
        return (
          <Button key={key} plain onPress={() => act.select(t.id)}>
            <Text wrap="truncate-end">
              <Text color="suggestion">{pointer(nav, key)}</Text>
              <Text>{nav.selected.includes(t.id) ? '● ' : '  '}</Text>
              <Text bold>{t.ref}</Text>
              <Text> {t.title}</Text>
              <Text dimColor>
                {t.stack ? ` · ${t.stack}` : ''}
                {t.risk === 'high' ? ' · high risk' : ''}
                {t.commit ? ` · ${t.commit}` : ''}
              </Text>
            </Text>
          </Button>
        )
      })}
      {ready.length === 0 && <Text dimColor>Nothing is ready to ship.</Text>}
      {shipped.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Shipped</Text>
          {shipped.map(t => (
            <Text wrap="truncate-end" dimColor>
              {t.ref} {t.title}
              {t.pr ? ` · ${t.pr}` : ''}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  )
}

export function pane(el: ElementTable, s: Snapshot, v: PaneView) {
  const { Box, Text, Input } = el
  const kind = kindOf(v.nav)
  const onRun = v.nav.place === 'run'
  return (
    <Box flexDirection="column">
      {onRun ? header(el, s) : <Text bold>{v.nav.place}</Text>}
      {v.nav.notice && <Text color={v.nav.notice.startsWith('press ') ? 'warning' : 'success'}>{v.nav.notice}</Text>}
      {onRun && trail(el, s, v.nav)}
      {v.nav.help && helpBox(el, s, v)}
      {v.nav.findings && (
        <Box flexDirection="column" borderStyle="round" paddingX={1} marginBottom={1}>
          <Text bold>Findings that recur</Text>
          <Text wrap="wrap">{v.findings || 'No finding recurred across recent runs.'}</Text>
        </Box>
      )}
      {onRun && kind === 'run' && v.nav.filtering && (
        <Input
          key="filter"
          label="Filter"
          placeholder="ticket id or name"
          value={v.nav.filter}
          autoFocus
          onInput={value => v.act.setFilter(value, false)}
          onSubmit={value => v.act.setFilter(value, true)}
        />
      )}
      {onRun && kind === 'run' && !v.nav.filtering && v.nav.filter && <Text dimColor>filter: {v.nav.filter} · esc clears</Text>}
      {onRun ? (kind === 'run' ? runScreen(el, s, v) : kind === 'ticket' ? ticketScreen(el, s, v) : agentScreen(el, s, v)) : factoryScreens(el, s, v)}
      {keyBar(el, s, v)}
    </Box>
  )
}
