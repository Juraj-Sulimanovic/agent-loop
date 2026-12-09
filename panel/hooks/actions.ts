import type { Detail, Factory, Nav, Place, Snapshot, TicketRow } from '../types'

// The actions the panel can take. The views and the help both read this table, so a key, its label
// and what it runs cannot drift apart. Nothing here touches a run file: each action is a CLI call
// or a prompt handed to Claude. Register runs it, after the confirming second press.

export type ActionCtx = {
  place: Place
  nav: Nav
  s: Snapshot
  detail: Detail | null
  factory: Factory | null
}

// The CLI's argv, or a slash command run as the person would type it: `/<command> <args>`.
export type Command = { argv: string[] } | { slash: { command: string; args: string } }

export type Action = {
  id: string
  hotkey: string
  label: (ctx: ActionCtx) => string
  confirm?: (ctx: ActionCtx) => string // absent: it changes nothing, so it runs on the first press
  applies: (ctx: ActionCtx) => boolean
  command: (ctx: ActionCtx) => Command
  done: (ctx: ActionCtx, stdout: string) => string
}

const LIVE = new Set(['running', 'quiet'])
const SETTLED = new Set(['ready', 'deferred', 'stopped', 'planned', 'needs-human'])

const live = (s: Snapshot) => LIVE.has(s.liveness)

// The ticket a ticket-scoped action applies to: the one open, else the focused row.
export function target(ctx: ActionCtx): TicketRow | undefined {
  const open = ctx.nav.stack[ctx.nav.stack.length - 1]
  const id = open?.id ?? focusedId(ctx.nav.focus.run)
  return id ? ctx.s.tickets.find(t => t.id === id) : undefined
}

function focusedId(key: string | undefined): string | undefined {
  if (!key) return undefined
  if (key.startsWith('t:') || key.startsWith('a:')) return key.split(':')[1]
  if (key.startsWith('b:') || key.startsWith('s:')) return key.slice(2)
  return undefined
}

// Tickets marked on the board or ship screen, or the focused one when none are marked.
export function chosen(ctx: ActionCtx): string[] {
  if (ctx.nav.selected.length) return ctx.nav.selected
  const id = focusedId(ctx.nav.focus[ctx.place])
  return id ? [id] : []
}

function refOf(ctx: ActionCtx, id: string): string {
  return (
    ctx.s.tickets.find(t => t.id === id)?.ref ??
    ctx.factory?.board.find(t => t.id === id)?.ref ??
    ctx.factory?.ship.find(t => t.id === id)?.ref ??
    `#${id}`
  )
}

function refs(ctx: ActionCtx, ids: string[]): string {
  return ids.map(id => refOf(ctx, id)).join(' ')
}

const handoffFailed = (t: TicketRow) => /handoff/i.test(t.why) && /fail/i.test(t.why)

const readyToShip = (ctx: ActionCtx) => (ctx.factory?.ship ?? []).filter(t => t.status === 'ready')

export const ACTIONS: Action[] = [
  {
    id: 'stop-run',
    hotkey: 'x',
    label: () => 'stop the run',
    confirm: () => 'press x again to stop the run',
    applies: ctx => ctx.place !== 'board' && ctx.place !== 'ship' && live(ctx.s),
    command: ctx => ({ argv: ['stop', ctx.s.runId] }),
    done: () => 'Stopping the run',
  },
  {
    id: 'stop-ticket',
    hotkey: 's',
    label: ctx => `stop ${target(ctx)?.ref ?? 'ticket'}`,
    confirm: ctx => `press s again to stop ${target(ctx)?.ref ?? 'the ticket'}`,
    applies: ctx => {
      const t = target(ctx)
      return (ctx.place === 'run' || ctx.nav.stack.length > 0) && live(ctx.s) && !!t && !SETTLED.has(t.status)
    },
    command: ctx => ({ argv: ['stop', ctx.s.runId, '--ticket', target(ctx)?.id ?? ''] }),
    done: ctx => `Stopping ${target(ctx)?.ref ?? 'the ticket'}`,
  },
  {
    id: 'resume',
    hotkey: 'r',
    label: () => 'resume',
    confirm: ctx => `press r again to resume ${ctx.s.runId}`,
    applies: ctx => ctx.place === 'run' && ctx.s.liveness === 'stopped',
    command: ctx => ({ argv: ['run', '--resume', ctx.s.runId, '--detach'] }),
    done: ctx => `Resuming ${ctx.s.runId}`,
  },
  {
    id: 'build',
    hotkey: 'g',
    label: () => 'build the plans',
    confirm: () => 'press g again to build the planned run',
    applies: ctx => ctx.place === 'run' && ctx.s.planOnly && ctx.s.liveness === 'finished',
    command: ctx => ({ argv: ['run', '--resume', ctx.s.runId, '--build', '--detach'] }),
    done: () => 'Building the planned run',
  },
  {
    id: 'retry-handoff',
    hotkey: 't',
    label: ctx => `retry handoff ${target(ctx)?.ref ?? ''}`.trim(),
    confirm: ctx => `press t again to retry the handoff of ${target(ctx)?.ref ?? 'the ticket'}`,
    applies: ctx => {
      const t = target(ctx)
      return !!t && handoffFailed(t) && (ctx.s.liveness === 'stopped' || ctx.s.liveness === 'finished')
    },
    command: ctx => ({ argv: ['run', '--resume', ctx.s.runId, '--detach'] }),
    done: ctx => `Retrying the handoff of ${target(ctx)?.ref ?? 'the ticket'}`,
  },
  {
    id: 'mark-ready',
    hotkey: 'm',
    label: ctx => `mark ${target(ctx)?.ref ?? ''} ready`.trim(),
    confirm: ctx => `press m again to mark ${target(ctx)?.ref ?? 'the ticket'} ready`,
    applies: ctx => target(ctx)?.status === 'needs-human',
    command: ctx => ({ argv: ['mark', target(ctx)?.id ?? '', 'ready'] }),
    done: (_ctx, stdout) => stdout.trim() || 'Marked ready',
  },
  {
    id: 'findings',
    hotkey: 'f',
    label: () => 'recurring findings',
    applies: () => true,
    command: () => ({ argv: ['findings'] }),
    done: () => '',
  },
  {
    id: 'start',
    hotkey: 'g',
    label: ctx => `start ${refs(ctx, chosen(ctx)) || 'a sprint'}`,
    confirm: ctx => `press g again to start ${refs(ctx, chosen(ctx))}`,
    applies: ctx => ctx.place === 'board' && chosen(ctx).length > 0,
    command: ctx => ({ argv: ['run', ...chosen(ctx), '--detach'] }),
    done: ctx => `Starting ${refs(ctx, chosen(ctx))}`,
  },
  {
    id: 'plan',
    hotkey: 'p',
    label: ctx => `plan ${refs(ctx, chosen(ctx)) || 'only'}`,
    confirm: ctx => `press p again to plan ${refs(ctx, chosen(ctx))} without building`,
    applies: ctx => ctx.place === 'board' && chosen(ctx).length > 0,
    command: ctx => ({ argv: ['run', ...chosen(ctx), '--plan', '--detach'] }),
    done: ctx => `Planning ${refs(ctx, chosen(ctx))}`,
  },
  {
    id: 'ship',
    hotkey: 's',
    label: ctx => {
      const ids = ctx.nav.selected.length ? ctx.nav.selected : readyToShip(ctx).map(t => t.id)
      return `ship ${refs(ctx, ids) || 'ready tickets'}`
    },
    confirm: ctx => {
      const ids = ctx.nav.selected.length ? ctx.nav.selected : readyToShip(ctx).map(t => t.id)
      return `press s again to ask Claude to ship ${refs(ctx, ids)}`
    },
    applies: ctx => ctx.place === 'ship' && readyToShip(ctx).length > 0,
    command: ctx => {
      const ids = ctx.nav.selected.length ? ctx.nav.selected : readyToShip(ctx).map(t => t.id)
      return { slash: { command: 'supersprint:ship', args: refs(ctx, ids) } } // the ship skill runs only when asked for by name
    },
    done: ctx => {
      const ids = ctx.nav.selected.length ? ctx.nav.selected : readyToShip(ctx).map(t => t.id)
      return `Asked Claude to ship ${refs(ctx, ids)}`
    },
  },
]

export const actionsFor = (ctx: ActionCtx): Action[] => ACTIONS.filter(a => a.applies(ctx))

export const actionById = (id: string): Action | undefined => ACTIONS.find(a => a.id === id)
