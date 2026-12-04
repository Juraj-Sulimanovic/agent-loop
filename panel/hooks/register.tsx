import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { forget, load } from './reader'
import { band, pane } from './views'

// A live view of the newest agent-loop run in this project. reader.ts turns the run folder into a
// snapshot; views.tsx draws it. This module refreshes the snapshot and hooks the band and the pane.

const PANE = 'agent-loop'
const TICK_MS = 1000 // a live run refreshes every second: only what changed is read again
const IDLE_MS = 5000 // a finished or stopped run, or none, every five
const BAND_AFTER_MS = 30 * 60 * 1000 // the band shows a finished or stopped run this long, then makes way

// Change the tag when Snapshot changes shape: it declines what an earlier version stored.
const snapshot = atom({ plugin: 'agent-loop-panel', key: 'snapshot' } as const, null, { shape: 'snapshot-6' })

let lastLoad = 0
let inFlight: Promise<void> | null = null // a slow refresh (git in many worktrees) must not overlap the next

async function refresh($: EngineInterface, force: boolean) {
  const before = await read($, snapshot)
  const now = await $.clock.now()
  const isLive = before?.liveness === 'running' || before?.liveness === 'quiet'
  if (!force && !isLive && now - lastLoad < IDLE_MS) return
  lastLoad = now
  const next = await load($)
  if (JSON.stringify(before) !== JSON.stringify(next)) await update($, snapshot, () => next)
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'agent-loop-panel', description: 'Show the live progress of the agent-loop run' })
    forget()
    await tick($, true)
    $.clock.every(TICK_MS, () => void tick($))
    return next(e)
  })

  on('command.run', { command: 'agent-loop-panel' }, async $ => {
    forget() // the session may have moved into a project since it started
    await tick($, true)
    const opened = await $.ui.open({ id: PANE, title: 'agent-loop', closeOnEscape: true })
    if (!(await read($, snapshot))) return { text: 'No agent-loop run in this project yet. The pane updates when one starts.' }
    return { text: opened.isPlaced ? 'agent-loop pane opened.' : 'agent-loop pane is waiting for a wider terminal.' }
  })

  // The band above the prompt: compact, at the bottom in every layout.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const s = await read($, snapshot)
    const now = await $.clock.now()
    const isLive = s !== null && (s.liveness === 'running' || s.liveness === 'quiet')
    const isRecent = s !== null && (isLive || now - (s.finishedMs ?? s.lastChangeMs) < BAND_AFTER_MS)
    if (!s || !isRecent || e.props.hasSurvey) return next(e)
    return band($.ui.resolve(e), s, e.props.maxRows)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const s = await read($, snapshot)
    if (!s) return <el.Text dimColor>No agent-loop run in this project yet.</el.Text>
    return pane(el, s)
  })
}
