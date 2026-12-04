import type { FeedLine } from '../types'

// The activity parser: what a running agent is doing, from the tail of its streamed log.
//
// The runner writes <ticket>.<label>.log as `$ <command>`, `--- stdout`, one JSON event per line
// while the agent runs, then `--- stderr` when it ends. Each tool streams its own event format.
// A line that is not an event of a known shape is skipped: an unknown format gives nothing, never
// an error.

export type Activity = {
  action?: string // the latest tool call: "Bash git ls-files", "Edit runs.ts"
  model?: string
  contextTokens?: number // what the model last read in: the conversation so far
  contextWindow?: number
}

type Event = Record<string, any>

const ACTION_MAX = 60

// One line, at most ACTION_MAX characters: the start of a long command is what tells it apart.
function shorten(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > ACTION_MAX ? `${line.slice(0, ACTION_MAX - 1)}…` : line
}

const base = (path: string) => (path.length > 40 ? path.split('/').slice(-2).join('/') : path)

// What a tool call works on, from its input: the file, the command, the pattern.
function target(input: Event | undefined): string {
  if (!input || typeof input !== 'object') return ''
  for (const key of ['file_path', 'path', 'notebook_path']) if (typeof input[key] === 'string') return base(input[key])
  for (const key of ['command', 'pattern', 'query', 'url', 'description', 'prompt']) if (typeof input[key] === 'string') return input[key]
  return ''
}

const call = (name: string, input: Event | undefined) => shorten(`${name} ${target(input)}`)

function claude(events: Event[]): Activity {
  const got: Activity = {}
  for (const e of events) {
    if (e.type === 'system' && e.subtype === 'init' && typeof e.model === 'string') got.model = e.model
    if (e.type !== 'assistant' || !e.message) continue
    const m = e.message
    if (typeof m.model === 'string') got.model = m.model
    const u = m.usage
    if (u && typeof u.input_tokens === 'number') {
      got.contextTokens = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    }
    for (const part of Array.isArray(m.content) ? m.content : []) {
      if (part?.type === 'tool_use' && typeof part.name === 'string') got.action = part.name === 'StructuredOutput' ? 'answering' : call(part.name, part.input)
    }
  }
  return got
}

// Codex reports tokens only per turn, summed over its model calls: not a context size, so none.
function codex(events: Event[]): Activity {
  const got: Activity = {}
  for (const e of events) {
    const item = e.item
    if ((e.type === 'item.started' || e.type === 'item.completed') && item) {
      if (item.type === 'command_execution' && typeof item.command === 'string') got.action = call('$', { command: item.command })
      else if (item.type === 'file_change' && Array.isArray(item.changes)) got.action = call('Edit', { path: item.changes.map((c: Event) => c?.path).filter(Boolean).join(', ') })
      else if (item.type === 'mcp_tool_call' && typeof item.tool === 'string') got.action = call(item.tool, item.arguments)
      else if (item.type === 'web_search') got.action = call('Search', { query: item.query })
      else if (item.type === 'agent_message' && e.type === 'item.completed') got.action = 'answering'
    }
  }
  return got
}

function cursor(events: Event[]): Activity {
  const got: Activity = {}
  for (const e of events) {
    if (e.type === 'system' && e.subtype === 'init' && typeof e.model === 'string') got.model = e.model
    if (e.type === 'tool_call' && e.subtype === 'started' && e.tool_call && typeof e.tool_call === 'object') {
      const [kind] = Object.keys(e.tool_call)
      if (!kind) continue
      const name = kind.replace(/ToolCall$/, '')
      got.action = call(name === 'shell' ? '$' : name.charAt(0).toUpperCase() + name.slice(1), e.tool_call[kind]?.args)
    }
  }
  return got
}

const PARSERS: Record<string, (events: Event[]) => Activity> = { claude, codex, cursor }

// The tool a log belongs to, from its `$ <command>` header.
export function toolOf(header: string): string | undefined {
  const m = /^\$ (\S+)/.exec(header)
  if (!m) return undefined
  const bin = (m[1] ?? '').split('/').pop() ?? ''
  return bin === 'cursor-agent' ? 'cursor' : bin in PARSERS ? bin : undefined
}

// The events in a piece of a log. `cut` says the piece starts mid-file, so its first line is partial.
export function events(text: string, cut: boolean): Event[] {
  const lines = text.split('\n')
  if (cut) lines.shift()
  const out: Event[] = []
  for (const line of lines) {
    if (line.startsWith('--- stderr')) break // what follows is the tool's stderr, not events
    if (!line.startsWith('{')) continue
    try {
      const e = JSON.parse(line)
      if (e && typeof e === 'object' && !Array.isArray(e)) out.push(e)
    } catch {
      // a line still being written, or not an event
    }
  }
  return out
}

export function parse(tool: string | undefined, evs: Event[]): Activity {
  const parser = tool ? PARSERS[tool] : undefined
  if (!parser) return {}
  try {
    return parser(evs)
  } catch {
    return {}
  }
}

// --- the feed: an agent's stream as lines to read, for its detail view ---

const FEED_TEXT_MAX = 160

const said = (text: unknown): FeedLine | null => {
  if (typeof text !== 'string' || !text.trim()) return null
  const line = text.replace(/\s+/g, ' ').trim()
  return { kind: 'text', text: line.length > FEED_TEXT_MAX ? `${line.slice(0, FEED_TEXT_MAX - 1)}…` : line }
}

function claudeFeed(events: Event[]): FeedLine[] {
  const out: FeedLine[] = []
  for (const e of events) {
    if (e.type === 'result') out.push({ kind: 'result', text: e.is_error ? `failed: ${e.subtype ?? 'error'}` : 'answered' })
    if (e.type !== 'assistant' || !Array.isArray(e.message?.content)) continue
    for (const part of e.message.content) {
      if (part?.type === 'text') {
        const line = said(part.text)
        if (line) out.push(line)
      } else if (part?.type === 'tool_use' && typeof part.name === 'string') {
        out.push(part.name === 'StructuredOutput' ? { kind: 'result', text: 'answering' } : { kind: 'tool', text: call(part.name, part.input) })
      }
    }
  }
  return out
}

function codexFeed(events: Event[]): FeedLine[] {
  const out: FeedLine[] = []
  for (const e of events) {
    const item = e.item
    if (e.type === 'turn.failed') out.push({ kind: 'result', text: `failed: ${e.error?.message ?? 'error'}` })
    if (e.type !== 'item.completed' || !item) continue
    if (item.type === 'command_execution' && typeof item.command === 'string') out.push({ kind: 'tool', text: call('$', { command: item.command }) })
    else if (item.type === 'file_change' && Array.isArray(item.changes)) out.push({ kind: 'tool', text: call('Edit', { path: item.changes.map((c: Event) => c?.path).filter(Boolean).join(', ') }) })
    else if (item.type === 'mcp_tool_call' && typeof item.tool === 'string') out.push({ kind: 'tool', text: call(item.tool, item.arguments) })
    else if (item.type === 'web_search') out.push({ kind: 'tool', text: call('Search', { query: item.query }) })
    else if (item.type === 'agent_message') {
      const line = said(item.text)
      if (line) out.push(line)
    }
  }
  return out
}

function cursorFeed(events: Event[]): FeedLine[] {
  const out: FeedLine[] = []
  for (const e of events) {
    if (e.type === 'result') out.push({ kind: 'result', text: e.is_error ? 'failed' : 'answered' })
    if (e.type === 'assistant' && Array.isArray(e.message?.content)) {
      for (const part of e.message.content) {
        const line = part?.type === 'text' ? said(part.text) : null
        if (line) out.push(line)
      }
    }
    if (e.type === 'tool_call' && e.subtype === 'started' && e.tool_call && typeof e.tool_call === 'object') {
      const [kind] = Object.keys(e.tool_call)
      if (!kind) continue
      const name = kind.replace(/ToolCall$/, '')
      out.push({ kind: 'tool', text: call(name === 'shell' ? '$' : name.charAt(0).toUpperCase() + name.slice(1), e.tool_call[kind]?.args) })
    }
  }
  return out
}

const FEEDS: Record<string, (events: Event[]) => FeedLine[]> = { claude: claudeFeed, codex: codexFeed, cursor: cursorFeed }

// What the agent did and said, oldest first; an unknown format gives nothing, never an error.
export function feed(tool: string | undefined, evs: Event[]): FeedLine[] {
  const of = tool ? FEEDS[tool] : undefined
  if (!of) return []
  try {
    return of(evs)
  } catch {
    return []
  }
}

// Context windows of models no finished agent of the run has reported one for. Only figures a
// tool reported in a real run: a wrong window is worse than no bar.
const WINDOWS: Record<string, number> = {
  'claude-opus-5-5': 1_000_000,
}

export function windowOf(model: string | undefined, learned: Map<string, number>): number | undefined {
  if (!model) return undefined
  return learned.get(model) ?? WINDOWS[model]
}
