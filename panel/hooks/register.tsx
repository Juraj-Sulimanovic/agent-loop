import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, UiPressArgument } from 'claude-code'

import type { Announced, Nav, NavItem, Place, Snapshot } from '../types'

import { actionById, type ActionCtx } from './actions'
import { back, boardKey, EMPTY, escaped, focused, kindOf, moved, opened, rows, screen, shipKey, top } from './nav'
import { detail as askDetail, factory as askFactory, forget, load } from './reader'
import { band, pane } from './views'
import type { Act } from './views'

// A live view of the newest supersprint run in this project. reader.ts reads the run model's
// snapshot (the runner's snapshot.json, or the CLI) and asks the run model's CLI for the detail of
// the opened ticket or agent (`detail`) and for the Board, Runs and Ship screens (`factory`); nav.ts
// says what the keys do; views.tsx draws it. This module keeps that state, refreshes it, and hooks
// the band, the pane and its keys.

const PANE = 'supersprint'
const TICK_MS = 1000 // a live run refreshes every second: only what changed is read again
const IDLE_MS = 5000 // a finished or stopped run, or none, every five
const BAND_AFTER_MS = 30 * 60 * 1000 // the band shows a finished or stopped run this long, then makes way

// Change a tag when its value changes shape: it declines what an earlier version stored.
const snapshot = atom({ plugin: 'supersprint', key: 'snapshot' } as const, null, { shape: 'snapshot-8' }) // the run the pane shows
const newest = atom({ plugin: 'supersprint', key: 'newest' } as const, null, { shape: 'newest-2' }) // the live run: band and notifications
const announced = atom({ plugin: 'supersprint', key: 'announced' } as const, null, { shape: 'announced-1' })
const nav = atom({ plugin: 'supersprint', key: 'nav' } as const, EMPTY, { shape: 'nav-2' })
const detail = atom({ plugin: 'supersprint', key: 'detail' } as const, null, { shape: 'detail-2' })
const factory = atom({ plugin: 'supersprint', key: 'factory' } as const, null, { shape: 'factory-2' })
const findingsText = atom({ plugin: 'supersprint', key: 'findings' } as const, '', { shape: 'findings-1' })

let lastLoad = 0
let inFlight: Promise<void> | null = null // a slow refresh (git in many worktrees) must not overlap the next
let factoryAt = 0
const FACTORY_MS = 10_000 // the board, past runs and ship list: slow, and not on the run's one-second tick

// The detail of what is open, asked again: on each refresh while it shows, and when it opens. A
// screen change asks outside the refresh's guard, so answers can arrive out of order: one is kept
// only if what it was asked for is still open.
async function refreshDetail($: EngineInterface) {
  const item = top(await read($, nav))
  const s = await read($, snapshot)
  const next = item && s ? await askDetail($, item, s) : null
  if (JSON.stringify(top(await read($, nav))) !== JSON.stringify(item)) return
  const before = await read($, detail)
  if (JSON.stringify(before) !== JSON.stringify(next)) await update($, detail, () => next)
}

// Two snapshots: the newest run, which the band and the notifications follow, and the run the pane
// shows. They are the same read unless a past run is open; a past run is finished, so its snapshot
// file does not change and costs one stat a tick.
async function refresh($: EngineInterface, force: boolean) {
  const before = await read($, newest)
  const now = await $.clock.now()
  const isLive = before?.liveness === 'running' || before?.liveness === 'quiet'
  if (!force && !isLive && now - lastLoad < IDLE_MS) return
  lastLoad = now
  const n = await read($, nav)
  const live = await load($, null)
  const viewed = n.viewRun ? await load($, n.viewRun) : live
  if (JSON.stringify(before) !== JSON.stringify(live)) await update($, newest, () => live)
  if (JSON.stringify(await read($, snapshot)) !== JSON.stringify(viewed)) await update($, snapshot, () => viewed)
  await openOnStart($, live)
  await refreshDetail($)
  await refreshFactory($)
  await notify($, live)
}

// The board, the past runs and what is ready to ship, from `supersprint.py factory`. Only while one
// of those screens shows, and not on every tick: asked at most every ten seconds. Its board takes
// "In a run" from the newest run, whatever the pane shows.
async function refreshFactory($: EngineInterface, force = false) {
  const n = await read($, nav)
  if (n.place === 'run') return
  const now = await $.clock.now()
  if (!force && now - factoryAt < FACTORY_MS) return
  factoryAt = now
  const next = await askFactory($)
  if (next) await update($, factory, () => next)
}

// One notification when a ticket of the newest run newly needs the person, and one when that run
// finishes. What was announced is kept in session state, so a reload of the panel announces only
// what changed meanwhile. The session's first look says nothing: opening a session must not
// announce what was already true.
async function notify($: EngineInterface, next: Snapshot | null) {
  const before = await read($, announced)
  // A read that finds no run mid-session (a run folder caught mid-write after a reload) keeps the
  // record: dropping it would announce the same run's tickets again on the next tick.
  if (!next && before !== null) return
  const now: Announced = {
    runId: next?.runId ?? null,
    needs: next ? next.tickets.filter(t => t.status === 'needs-human').map(t => t.id) : [],
    finished: next?.liveness === 'finished',
  }
  // Written before anything is raised: a reload in the middle never announces twice.
  if (JSON.stringify(before) !== JSON.stringify(now)) await update($, announced, () => now)
  if (before === null || !next) return
  let prev: Pick<Announced, 'needs' | 'finished'> = before
  if (before.runId !== next.runId) {
    // Another run. Live at first sight, the session saw it start: track it from empty, so a ticket
    // that needs the person in its first seconds is announced. Already over (a project switch, say):
    // its first look is quiet, like a session's.
    if (next.liveness !== 'running' && next.liveness !== 'quiet') return
    prev = { needs: [], finished: false }
  }
  const fresh = now.needs.filter(id => !prev.needs.includes(id))
  if (fresh.length) {
    const names = fresh.map(id => next.tickets.find(t => t.id === id)?.ref ?? `#${id}`)
    await $.ui.notify(`${names.join(', ')} ${fresh.length === 1 ? 'needs' : 'need'} you`)
  }
  if (now.finished && !prev.finished) await $.ui.notify([`Run ${next.runId} finished`, next.countsText].filter(Boolean).join(' · '))
}

// The run seen at the last refresh; undefined until the session's first look.
let seen: { runId: string; isLive: boolean } | null | undefined

// A sprint started (a new run, or a stopped or planned one resumed) opens the pane by itself. The
// run already there when the session starts does not: /supersprint-panel opens that one.
async function openOnStart($: EngineInterface, s: Snapshot | null) {
  const isLive = s !== null && (s.liveness === 'running' || s.liveness === 'quiet')
  const isStart = seen !== undefined && s !== null && isLive && (seen === null || seen.runId !== s.runId || !seen.isLive)
  seen = s ? { runId: s.runId, isLive } : null
  if (isStart) await $.ui.open({ id: PANE, title: 'supersprint', closeOnEscape: true })
}

async function tick($: EngineInterface, force = false) {
  if (inFlight) {
    if (!force) return
    await inFlight
  }
  inFlight = refresh($, force).finally(() => {
    inFlight = null
  })
  return inFlight
}

// Moves the pane's focus ring onto a row; the state remembers it either way, for the pointer and
// for the way back.
async function focusRow($: EngineInterface, key: string | undefined) {
  if (!key) return
  await update($, nav, n => focused(n, key))
  // The ▸ pointer follows the state either way; the ring moves where the surface can move it.
  await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
}

async function setNav($: EngineInterface, change: (n: Nav) => Nav) {
  const before = await read($, nav)
  const after = change(before)
  await update($, nav, () => after)
  if (screen(before) !== screen(after)) {
    await refreshDetail($)
    await focusRow($, after.focus[screen(after)]) // back where the person was on that screen
  }
}

async function move($: EngineInterface, delta: number) {
  const n = await read($, nav)
  const s = await read($, snapshot)
  if (!s) return
  await focusRow($, moved(n, rows(s, n, await read($, detail), await read($, factory)), delta))
}

async function ctxOf($: EngineInterface): Promise<ActionCtx | null> {
  const s = await read($, snapshot)
  if (!s) return null
  const n = await read($, nav)
  return { place: n.place, nav: n, s, detail: await read($, detail), factory: await read($, factory) }
}

// The first press of an action asks; the second runs it. Findings and a failed command skip the
// second press. A command is the CLI; shipping runs the ship skill's slash command. The panel never
// writes a run file itself.
async function perform($: EngineInterface, id: string) {
  const action = actionById(id)
  const ctx = await ctxOf($)
  if (!action || !ctx || !action.applies(ctx)) return
  if (action.confirm && ctx.nav.pending !== id) {
    await setNav($, n => ({ ...n, pending: id, notice: action.confirm!(ctx) }))
    return
  }
  await setNav($, n => ({ ...n, pending: null, notice: '' }))
  const command = action.command(ctx)
  if ('slash' in command) {
    await $.command.run(command.slash)
    await setNav($, n => ({ ...n, notice: action.done(ctx, ''), selected: [] }))
    return
  }
  const cwd = await $.session.root()
  const result = await $.process.run(['python3', `${$.plugin.root}/scripts/supersprint.py`, ...command.argv], { cwd }).catch((e: unknown) => ({
    exitCode: 1,
    stdout: '',
    stderr: e instanceof Error ? e.message : String(e),
  }))
  if (id === 'findings') {
    await update($, findingsText, () => result.stdout.trim() || 'No finding recurred across recent runs.')
    await setNav($, n => ({ ...n, findings: true, notice: '' }))
    return
  }
  const notice = result.exitCode === 0 ? action.done(ctx, result.stdout) : (result.stderr || result.stdout || 'the command failed').trim()
  await setNav($, n => ({ ...n, notice }))
  if (result.exitCode === 0) await tick($, true)
}

function actions($: EngineInterface): Act {
  return {
    open: (item: NavItem, from: string) => setNav($, n => opened(n, item, from)),
    move: delta => move($, delta),
    back: () => setNav($, back),
    help: () => setNav($, n => ({ ...n, help: !n.help })),
    filter: () => setNav($, n => ({ ...n, filtering: true, help: false })),
    setFilter: (value, done) => setNav($, n => ({ ...n, filter: value.trim(), filtering: !done })),
    expand: () => setNav($, n => ({ ...n, expanded: !n.expanded })),
    run: id => perform($, id),
    place: async (place: Place) => {
      await setNav($, n => ({ ...n, place, viewRun: place === 'run' ? null : n.viewRun, pending: null, notice: '', selected: [], stack: place === 'run' ? n.stack : [] }))
      if (place === 'run') await tick($, true)
      else await refreshFactory($, true)
    },
    select: async (id?: string) => {
      await setNav($, n => {
        const key = id ? (n.place === 'ship' ? shipKey(id) : boardKey(id)) : n.focus[screen(n)]
        const tid = id ?? (key && (key.startsWith('b:') || key.startsWith('s:')) ? key.slice(2) : '')
        if (!tid || !key) return n
        const selected = n.selected.includes(tid) ? n.selected.filter(x => x !== tid) : [...n.selected, tid]
        return focused({ ...n, selected, pending: null }, key)
      })
    },
    openRun: async (id: string) => {
      await setNav($, n => ({ ...n, place: 'run', viewRun: id, stack: [], pending: null, notice: '' }))
      await tick($, true)
    },
    copy: async (text: string, e: UiPressArgument) => {
      const r = await $.ui.copy({ text, surface: e.surface })
      await $.ui.toast(r.isCopied ? `Copied ${text}` : `Could not copy: ${r.reason}`)
    },
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'supersprint-panel', description: 'Show the live progress of the supersprint run' })
    forget()
    seen = undefined // the run already there is not a start
    // What was announced stays: it is session state, and this hook runs again at a hot reload.
    factoryAt = 0
    await tick($, true)
    $.clock.every(TICK_MS, () => void tick($))
    return next(e)
  })

  on('command.run', { command: 'supersprint-panel' }, async $ => {
    forget() // the session may have moved into a project since it started
    await tick($, true)
    const opened = await $.ui.open({ id: PANE, title: 'supersprint', focus: true, closeOnEscape: true })
    if (!(await read($, snapshot))) return { text: 'No supersprint run in this project yet. The pane updates when one starts.' }
    return { text: opened.isPlaced ? 'supersprint pane opened. ? lists the keys.' : 'supersprint pane is waiting for a wider terminal.' }
  })

  // Escape undoes one layer (help, filter, screen) before it closes the pane; the arrows move
  // between rows where there are rows. A key hook has 50 ms: it decides from one read, answers at
  // once, and does the work after. Other keys never reach these hooks: hotkeys, Tab, scrolling.
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    const after = escaped(await read($, nav))
    if (!after) return next(e)
    void setNav($, () => after)
    return {}
  })
  for (const key of ['up', 'down'] as const) {
    on('ui.key', { component: 'Pane', requestId: PANE, key }, async ($, e, next) => {
      const n = await read($, nav)
      if (kindOf(n) === 'agent' || n.filtering) return next(e) // there the arrows scroll, or edit the field
      void move($, key === 'down' ? 1 : -1)
      return {}
    })
  }

  // The ring moved onto a row (Tab, a click, a press): remember it for the pointer and the way back.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.element && /^(t:|a:|b:|r:|s:)/.test(e.element)) {
      const key = e.element
      await update($, nav, n => (n.focus[screen(n)] === key ? n : focused(n, key)))
    }
    return next(e)
  })

  // The band above the prompt: compact, at the bottom in every layout. It follows the newest run,
  // whatever the pane shows.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const s = await read($, newest)
    const now = await $.clock.now()
    const isLive = s !== null && (s.liveness === 'running' || s.liveness === 'quiet')
    const isRecent = s !== null && (isLive || now - (s.finishedMs ?? s.lastChangeMs) < BAND_AFTER_MS)
    if (!s || !isRecent || e.props.hasSurvey) return next(e)
    return band($.ui.resolve(e), s, e.props.maxRows)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const s = await read($, snapshot)
    if (!s) return <el.Text dimColor>No supersprint run in this project yet.</el.Text>
    return pane(el, s, {
      nav: await read($, nav),
      detail: await read($, detail),
      cols: e.props.bodyColumns,
      act: actions($),
      factory: await read($, factory),
      findings: await read($, findingsText),
    })
  })
}
