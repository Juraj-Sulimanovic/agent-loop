import type { Detail, Factory, Nav, NavItem, Place, Snapshot, TicketRow } from '../types'

import { actionsFor, type ActionCtx } from './actions'

// Navigation: which screen shows, which row has the focus on each, the filter and the help overlay.
// Pure functions of the state; register.tsx keeps the state and calls these.

export const EMPTY: Nav = {
  place: 'run',
  stack: [],
  focus: {},
  filter: '',
  filtering: false,
  help: false,
  expanded: false,
  pending: null,
  notice: '',
  selected: [],
  viewRun: null,
  findings: false,
}

export const top = (nav: Nav): NavItem | undefined => nav.stack[nav.stack.length - 1]

// The screen shown: a factory screen, or on the run 'run', 'ticket:<id>' or 'agent:<id>:<label>'.
export function screen(nav: Nav): string {
  if (nav.place !== 'run') return nav.place
  const item = top(nav)
  if (!item) return 'run'
  return item.kind === 'ticket' ? `ticket:${item.id}` : `agent:${item.id}:${item.label}`
}

export const kindOf = (nav: Nav): 'run' | 'ticket' | 'agent' => (nav.place === 'run' ? top(nav)?.kind : undefined) ?? 'run'

// A row's key, which is also its Button's key: stable across redraws, so the focus stays on it.
export const ticketKey = (id: string) => `t:${id}`
export const agentKey = (id: string, label: string) => `a:${id}:${label}`

export function itemOf(key: string): NavItem | null {
  if (key.startsWith('t:')) return { kind: 'ticket', id: key.slice(2) }
  const m = /^a:([^:]+):(.+)$/.exec(key)
  return m ? { kind: 'agent', id: m[1] as string, label: m[2] as string } : null
}

// The tickets the filter lets through: by id, ref or name, case ignored.
export function shown(s: Snapshot, nav: Nav): TicketRow[] {
  const q = nav.filter.trim().toLowerCase()
  if (!q) return s.tickets
  return s.tickets.filter(t => t.id.toLowerCase().includes(q) || t.ref.toLowerCase().includes(q) || t.name.toLowerCase().includes(q))
}

// The rows the focus moves over on the screen shown, in the order they are drawn.
export const boardKey = (id: string) => `b:${id}`
export const runKey = (id: string) => `r:${id}`
export const shipKey = (id: string) => `s:${id}`

export function rows(s: Snapshot, nav: Nav, detail: Detail | null, factory: Factory | null = null): string[] {
  if (nav.place === 'board') return (factory?.board ?? []).map(t => boardKey(t.id))
  if (nav.place === 'runs') return (factory?.runs ?? []).map(r => runKey(r.id))
  if (nav.place === 'ship') return (factory?.ship ?? []).filter(t => t.status === 'ready').map(t => shipKey(t.id))
  const item = top(nav)
  if (!item) return shown(s, nav).flatMap(t => [ticketKey(t.id), ...t.running.map(a => agentKey(t.id, a.label))])
  if (item.kind === 'ticket' && detail?.kind === 'ticket' && detail.id === item.id) return detail.agents.map(a => agentKey(item.id, a.label))
  return []
}

// The row `delta` rows from the focused one, clamped; with none focused, the first or the last.
export function moved(nav: Nav, all: string[], delta: number): string | undefined {
  if (!all.length) return undefined
  const key = nav.focus[screen(nav)] ?? ''
  let at = all.indexOf(key)
  // A focused agent that finished is gone from the run screen: go on from its ticket.
  if (at < 0 && key.startsWith('a:')) at = all.indexOf(ticketKey(key.split(':')[1] ?? ''))
  if (at < 0) return delta > 0 ? all[0] : all[all.length - 1]
  return all[Math.max(0, Math.min(all.length - 1, at + delta))]
}

export const focused = (nav: Nav, key: string): Nav => ({ ...nav, focus: { ...nav.focus, [screen(nav)]: key } })

// Opening keeps the row it was opened from focused on the screen left behind, for the way back.
export function opened(nav: Nav, item: NavItem, from: string): Nav {
  const kept = focused(nav, from)
  return { ...kept, stack: [...kept.stack, item], help: false, filtering: false, expanded: false }
}

export const back = (nav: Nav): Nav => ({ ...nav, stack: nav.stack.slice(0, -1), help: false, expanded: false })

// Escape, one layer at a time: a confirmation, the findings, the help, the filter field, the screen,
// the filter, then back from a past run. Undefined when nothing is left to undo: the pane then closes.
export function escaped(nav: Nav): Nav | undefined {
  if (nav.pending) return { ...nav, pending: null, notice: '' }
  if (nav.findings) return { ...nav, findings: false }
  if (nav.help) return { ...nav, help: false }
  if (nav.filtering) return { ...nav, filtering: false }
  if (nav.stack.length) return back(nav)
  if (nav.filter) return { ...nav, filter: '' }
  if (nav.place === 'run' && nav.viewRun) return { ...nav, place: 'runs', viewRun: null }
  return undefined
}

export const PLACES: { place: Place; hotkey: string }[] = [
  { place: 'board', hotkey: '1' },
  { place: 'runs', hotkey: '2' },
  { place: 'run', hotkey: '3' },
  { place: 'ship', hotkey: '4' },
]

// The keys of each screen. The key bar draws the ones with a hotkey; the help lists them all; so
// the two cannot disagree. `when` leaves a key out where it does nothing.
export type KeyHelp = { id: string; keys: string; hotkey?: string; inline?: true; label: string } // inline: its Button sits in the view, not the bar

export function keysFor(nav: Nav, detail: Detail | null, s?: Snapshot | null, factory: Factory | null = null): KeyHelp[] {
  const kind = kindOf(nav)
  const keys: KeyHelp[] = []
  const hasRows = nav.place !== 'run' || kind !== 'agent'
  if (hasRows) {
    keys.push({ id: 'down', keys: 'j ↓', hotkey: 'j', label: 'next' }, { id: 'up', keys: 'k ↑', hotkey: 'k', label: 'previous' })
    const open =
      nav.place === 'board' || nav.place === 'ship' ? 'select' : nav.place === 'runs' ? 'open run' : kind === 'run' ? 'open ticket or agent' : 'open agent'
    keys.push({ id: 'open', keys: 'enter', label: open })
  }
  if (nav.place === 'board' || nav.place === 'ship') keys.push({ id: 'select', keys: 'v', hotkey: 'v', label: 'select' })
  if (nav.place === 'run' && kind !== 'run') keys.push({ id: 'back', keys: 'esc h', hotkey: 'h', label: 'back' })
  if (nav.place === 'run' && kind === 'run') keys.push({ id: 'filter', keys: '/', hotkey: '/', label: nav.filter ? `filter: ${nav.filter}` : 'filter tickets' })
  for (const p of PLACES) keys.push({ id: `place-${p.place}`, keys: p.hotkey, hotkey: p.hotkey, label: p.place })
  if (kind === 'ticket' && detail?.kind === 'ticket') {
    if (detail.branch) keys.push({ id: 'copy-branch', keys: 'b', hotkey: 'b', inline: true, label: 'copy branch' })
    if (detail.worktree) keys.push({ id: 'copy-worktree', keys: 'w', hotkey: 'w', inline: true, label: 'copy worktree path' })
    if (detail.commit) keys.push({ id: 'copy-commit', keys: 'c', hotkey: 'c', inline: true, label: 'copy commit' })
  }
  if (kind === 'agent' && detail?.kind === 'agent' && detail.promptLines > PROMPT_LINES) {
    keys.push({ id: 'expand', keys: 'p', hotkey: 'p', label: nav.expanded ? 'shorten prompt' : 'whole prompt' })
  }
  if (s) {
    const ctx: ActionCtx = { place: nav.place, nav, s, detail, factory }
    for (const a of actionsFor(ctx)) keys.push({ id: a.id, keys: a.hotkey, hotkey: a.hotkey, label: a.label(ctx) })
  }
  keys.push({ id: 'help', keys: '?', hotkey: '?', label: nav.help ? 'hide keys' : 'keys' })
  if (nav.place === 'run' && kind === 'run') keys.push({ id: 'close', keys: 'esc', label: nav.viewRun ? 'back to runs' : nav.filter ? 'clear filter' : 'close pane' })
  keys.push({ id: 'scroll', keys: hasRows ? 'pgup pgdn' : '↑ ↓ pgup pgdn', label: 'scroll' })
  return keys
}

export const PROMPT_LINES = 30 // of an agent's prompt, before `p` shows the rest
