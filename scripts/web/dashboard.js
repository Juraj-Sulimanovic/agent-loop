// The supersprint dashboard page. It knows nothing of runs or tickets: it draws whatever screen the
// server sends (title, header lines, sections of rows with cells, tones, bars, blocks, links and
// children, and the list beside an opened item), and sends keys, clicks and locations back. Plain
// JavaScript, no build step, nothing from the internet. Text from the run is only ever set with
// textContent, and only http(s) addresses become outside links.
//
// What is open lives in the address (#/<location>), so a reload, a second tab and the browser's back
// and forward buttons work: back does what Esc does.

'use strict'

const TONES = new Set(['accent', 'ok', 'warning', 'error', 'dim'])
const NAMED_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Shift+Tab', 'Enter', 'Escape', 'PageUp', 'PageDown', 'Home', 'End', 'Backspace'])
const PREVENT = new Set(['Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', ' '])

let lastSeq = 0
let lastFocus = null
let tab = '' // this page's session; a reload or a duplicated tab starts its own, at the address
let source = null
let retry = null
let shownLoc = null // the location of the screen drawn
let historyReady = false
let going = null // a location asked for by back, forward or a link, until a screen shows it
let pushNext = false // a link was followed: the screen it brings gets its own history entry
let backing = false // this page called history.back() and waits for it to land
let pending = null // a screen that came while it waited
let lastScreen = null // the screen drawn last
const drawn = new Map() // section node -> the JSON it was drawn from, to keep unchanged ones in place

const $ = id => document.getElementById(id)

function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

const toneClass = tone => (TONES.has(tone) ? `tone-${tone}` : '')
const isWeb = href => typeof href === 'string' && /^https?:\/\/\S+$/.test(href)
const hashOf = loc => `#/${loc || ''}`
const hashLoc = () => (location.hash.startsWith('#/') ? location.hash.slice(2) : '')

function cells(list) {
  const line = el('span', 'cells')
  for (const c of list || []) {
    const span = el('span', [toneClass(c.tone), c.bold ? 'bold' : ''].filter(Boolean).join(' '), String(c.text ?? ''))
    if (c.drop) span.dataset.drop = String(c.drop)
    line.appendChild(span)
  }
  return line
}

function bar(b) {
  const node = el('div', ['bar', toneClass(b.tone), b.running ? 'running' : ''].filter(Boolean).join(' '))
  const fill = el('div', 'fill')
  if (!b.running) {
    const pct = b.total > 0 ? Math.max(0, Math.min(100, (100 * b.done) / b.total)) : 0
    fill.style.width = `${pct}%`
  }
  node.setAttribute('role', 'progressbar')
  node.setAttribute('aria-valuemin', '0')
  node.setAttribute('aria-valuemax', String(b.total || 0))
  node.setAttribute('aria-valuenow', String(b.done || 0))
  node.appendChild(fill)
  return node
}

// --- blocks: long text, drawn by kind --------------------------------------------------------------

function diffBlock(text) {
  const pre = el('pre', 'block block-diff')
  for (const line of String(text).split('\n')) {
    let cls = ''
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) cls = 'meta'
    else if (line.startsWith('+')) cls = 'add'
    else if (line.startsWith('-')) cls = 'del'
    else if (line.startsWith('@@')) cls = 'hunk'
    pre.appendChild(el('span', cls, `${line}\n`))
  }
  return pre
}

// Inline Markdown: `code`, **bold**, *em*, and [text](address), as nodes.
function inline(parent, text) {
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let at = 0
  let m
  while ((m = re.exec(text))) {
    if (m.index > at) parent.appendChild(document.createTextNode(text.slice(at, m.index)))
    if (m[1] !== undefined) parent.appendChild(el('code', '', m[1]))
    else if (m[2] !== undefined) parent.appendChild(el('strong', '', m[2]))
    else if (m[3] !== undefined) parent.appendChild(el('em', '', m[3]))
    else if (isWeb(m[5])) {
      const a = el('a', '', m[4])
      a.href = m[5]
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      parent.appendChild(a)
    } else parent.appendChild(document.createTextNode(m[4]))
    at = re.lastIndex
  }
  if (at < text.length) parent.appendChild(document.createTextNode(text.slice(at)))
  return parent
}

// A handoff note as a readable page: headings, paragraphs, lists, quotes and code.
function markdown(text) {
  const root = el('div', 'block block-markdown')
  const lines = String(text).split('\n')
  let list = null
  let para = null
  const close = () => {
    list = null
    para = null
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    let m
    if (/^```/.test(line)) {
      close()
      const code = []
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i])
      root.appendChild(el('pre', 'block', code.join('\n')))
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      close()
      root.appendChild(inline(el(`h${Math.min(6, m[1].length + 2)}`), m[2]))
    } else if ((m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line))) {
      para = null
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul'
      if (!list || list.tagName.toLowerCase() !== tag) {
        list = el(tag)
        root.appendChild(list)
      }
      const item = el('li')
      const box = /^\[( |x|X)\]\s+(.*)$/.exec(m[2])
      if (box) {
        const check = el('input')
        check.type = 'checkbox'
        check.disabled = true
        check.checked = box[1] !== ' '
        item.appendChild(check)
        item.appendChild(document.createTextNode(' '))
      }
      list.appendChild(inline(item, box ? box[2] : m[2]))
    } else if ((m = /^>\s?(.*)$/.exec(line))) {
      close()
      root.appendChild(inline(el('blockquote'), m[1]))
    } else if (!line.trim()) {
      close()
    } else if (list && /^\s+/.test(line)) {
      inline(list.lastChild, ` ${line.trim()}`)
    } else {
      list = null
      if (!para) {
        para = el('p')
        root.appendChild(para)
      } else para.appendChild(document.createTextNode(' '))
      inline(para, line)
    }
  }
  return root
}

function blockNode(b) {
  if (b.kind === 'diff') return diffBlock(b.text)
  if (b.kind === 'handoff') return markdown(b.text)
  return el('pre', `block block-${String(b.kind).replace(/[^a-z0-9_-]/gi, '')}`, String(b.text ?? ''))
}

// --- links ---------------------------------------------------------------------------------------

function copyButton(value) {
  const button = el('button', 'copy', 'copy')
  button.type = 'button'
  button.title = `Copy ${value}`
  button.addEventListener('click', async () => {
    button.blur() // the keys go back to the page
    try {
      await navigator.clipboard.writeText(value)
      button.textContent = 'copied'
    } catch {
      button.textContent = 'copy failed'
    }
    setTimeout(() => (button.textContent = 'copy'), 1500)
  })
  return button
}

// A row's cells, inside the link it has: to another place of this page, or out to a web address.
function linked(r, content) {
  const link = r.link || {}
  if (typeof link.go === 'string') {
    const a = el('a', 'go')
    a.href = hashOf(link.go)
    a.dataset.go = link.go
    a.appendChild(content)
    return a
  }
  if (isWeb(link.href)) {
    const a = el('a', 'out')
    a.href = link.href
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.appendChild(content)
    return a
  }
  return content
}

// --- rows, sections, the screen ------------------------------------------------------------------

function row(r, focus) {
  const wrap = el('div', 'item')
  const line = el('div', ['row', r.focusable ? 'focusable' : '', r.key === focus ? 'focused' : '', r.bar ? 'with-bar' : '', r.block ? 'with-block' : '', r.current ? 'current' : ''].filter(Boolean).join(' '))
  line.dataset.key = r.key
  if (r.block) line.appendChild(blockNode(r.block))
  else line.appendChild(linked(r, cells(r.cells)))
  if (r.link && typeof r.link.copy === 'string' && r.link.copy) line.appendChild(copyButton(r.link.copy))
  if (r.bar) line.appendChild(bar(r.bar))
  wrap.appendChild(line)
  if (r.children && r.children.length) {
    const kids = el('div', 'children')
    for (const c of r.children) kids.appendChild(row(c, focus))
    wrap.appendChild(kids)
  }
  return wrap
}

function sectionNode(s, focus) {
  const sec = el('section', `section section-${String(s.key).replace(/[^a-z0-9_-]/gi, '')}`)
  if (s.title) sec.appendChild(el('h2', '', s.title))
  const rows = el('div', 'rows')
  for (const r of s.rows || []) rows.appendChild(row(r, focus))
  sec.appendChild(rows)
  return sec
}

// The sections into `parent`, keeping in place each one that did not change: a live run redraws every
// second, and a diff being read must keep its selection and scroll.
function reconcile(parent, sections, focus) {
  const old = [...parent.children]
  const byJson = new Map()
  for (const node of old) byJson.set(drawn.get(node), node)
  const next = sections.map(s => {
    const json = JSON.stringify([s, (s.rows || []).some(r => hasKey(r, focus)) ? focus : null])
    const kept = byJson.get(json)
    if (kept) {
      byJson.delete(json)
      return kept
    }
    const node = sectionNode(s, focus)
    drawn.set(node, json)
    return node
  })
  // Remove what goes first, so the sections kept never move: a node moved loses its selection.
  const keep = new Set(next)
  for (const node of old) {
    if (keep.has(node)) continue
    drawn.delete(node)
    node.remove()
  }
  next.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null)
  })
}

const hasKey = (r, key) => key !== null && (r.key === key || (r.children || []).some(c => hasKey(c, key)))

function render(screen) {
  document.title = screen.title ? `${screen.title} · supersprint` : 'supersprint'
  $('title').textContent = screen.title || 'supersprint'
  $('header').replaceChildren(...(screen.header || []).map(line => {
    const div = el('div', 'line')
    div.appendChild(cells(line))
    return div
  }))
  const notice = $('notice')
  notice.textContent = screen.notice || ''
  notice.hidden = !screen.notice
  if ($('sections').firstElementChild && !drawn.has($('sections').firstElementChild)) $('sections').replaceChildren()
  reconcile($('sections'), screen.sections || [], screen.focus ?? null)
  const aside = screen.aside || []
  reconcile($('aside'), aside, null)
  $('aside').hidden = !aside.length
  $('app').classList.toggle('with-aside', aside.length > 0)
  const keys = $('keys')
  const parts = (screen.keys || []).map(k => {
    const span = el('span', 'key')
    span.appendChild(el('kbd', '', k.key))
    span.appendChild(document.createTextNode(k.label))
    return span
  })
  const status = el('span', 'status', source && source.readyState === 1 ? 'live' : '')
  status.id = 'status'
  keys.replaceChildren(...parts, status)
  // Scroll to the focus only when it moved: a live run redraws every second, and the person may
  // have scrolled away on purpose.
  if (screen.focus !== lastFocus) {
    lastFocus = screen.focus
    const focused = document.querySelector('#sections .row.focused')
    if (focused) focused.scrollIntoView({ block: 'nearest' })
  }
}

// --- the address ---------------------------------------------------------------------------------
//
// Each history entry holds its location and the one before it. Opening pushes an entry for each step
// of the screen's trail past the current one; Esc, when the entry beneath is where it leads, goes back
// to it, so back and forward stay true; anything else replaces the entry. A page opened at a deep
// address first lays down the trail beneath it, so back leads through the ticket to the run, as Esc
// does.

function syncHistory(screen) {
  if (backing) {
    pending = screen // after the back this page asked for: history.state is not there yet
    return
  }
  const loc = screen.location || ''
  const trail = Array.isArray(screen.trail) && screen.trail.length ? screen.trail : [loc]
  if (going !== null) return // a screen from before the browser moved: the /go answer is on the way
  if (!historyReady) {
    historyReady = true
    if (!history.state || history.state.loc !== loc) {
      history.replaceState({ loc: trail[0], prev: null }, '', hashOf(trail[0]))
      for (let i = 1; i < trail.length; i++) history.pushState({ loc: trail[i], prev: trail[i - 1] }, '', hashOf(trail[i]))
    }
    shownLoc = loc
    return
  }
  if (loc === shownLoc) return
  const st = history.state || {}
  const from = trail.lastIndexOf(st.loc)
  if (loc === st.loc) {
    // the browser is already there (back, forward)
  } else if (st.prev === loc) {
    shownLoc = loc
    backing = true
    history.back() // Esc: the entry beneath is where it leads
    return
  } else if (from >= 0 && from < trail.length - 1) {
    // opened from here: an entry for each step on the way, so back leads through them as Esc does
    for (let i = from + 1; i < trail.length; i++) history.pushState({ loc: trail[i], prev: trail[i - 1] }, '', hashOf(trail[i]))
  } else if (pushNext) {
    history.pushState({ loc, prev: st.loc ?? null }, '', hashOf(loc))
  } else {
    history.replaceState({ loc, prev: null }, '', hashOf(loc)) // what lies beneath this entry is not known
  }
  shownLoc = loc
}

// Back, forward or a link: the session goes there, and the screen it answers with is drawn and kept in
// the history even when it is not the place asked for (a run that is gone shows the newest).
async function go(loc, push) {
  going = loc
  const data = await send('/go', { at: loc })
  going = null
  pushNext = push
  if (data && data.seq >= lastSeq) apply(data, true)
  else if (lastScreen) syncHistory(lastScreen) // a newer screen came while it waited: it is the one shown
  pushNext = false
}

window.addEventListener('popstate', e => {
  const loc = e.state && typeof e.state.loc === 'string' ? e.state.loc : hashLoc()
  if (backing) {
    backing = false // the back that Esc asked for has landed
    const next = pending
    pending = null
    if (next) syncHistory(next)
    return
  }
  if (loc === shownLoc) return
  go(loc, false)
})

// --- talking to the server -----------------------------------------------------------------------

function apply(data, force = false) {
  if (!data || typeof data.seq !== 'number' || !data.screen) return
  if (data.seq < lastSeq || (data.seq === lastSeq && !force)) return
  lastSeq = data.seq
  lastScreen = data.screen
  render(data.screen)
  syncHistory(data.screen)
}

function setStatus(text) {
  const s = $('status')
  if (s) s.textContent = text
}

function connect() {
  clearTimeout(retry)
  const at = shownLoc ?? hashLoc()
  const query = [tab ? `tab=${encodeURIComponent(tab)}` : '', `at=${encodeURIComponent(at)}`].filter(Boolean).join('&')
  source = new EventSource(`/events?${query}`)
  source.onmessage = e => {
    let data
    try {
      data = JSON.parse(e.data)
    } catch {
      return
    }
    if (data.tab && data.tab !== tab) {
      tab = data.tab
      lastSeq = 0 // a new session counts from the start
    }
    apply(data)
    setStatus('live')
  }
  source.onerror = () => {
    source.close()
    setStatus('reconnecting…')
    retry = setTimeout(connect, 1000)
  }
}

// A POST to the tab's session; its answer, or null.
async function send(path, body) {
  if (!tab) return null
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ tab, ...body }),
    })
    return res.ok ? await res.json() : null
  } catch {
    setStatus('reconnecting…')
    return null
  }
}

async function post(path, body) {
  apply(await send(path, body))
}

function keyName(e) {
  if (e.key === 'Tab' && e.shiftKey) return 'Shift+Tab'
  return e.key
}

// One listener for every row, on press rather than release: the rows are redrawn every second, and a
// click that straddles a redraw would land on a row that is gone.
$('sections').addEventListener('mousedown', e => {
  if (e.button !== 0 || e.target.closest('button')) return
  const line = e.target.closest('.row.focusable')
  if (line && line.dataset.key) post('/click', { row: line.dataset.key })
})

// A link to another place of the page opens it in this tab's session; with a modifier, or the middle
// button, the browser opens the address in a new tab, which starts there.
document.addEventListener('click', e => {
  const a = e.target.closest('a.go')
  if (!a || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  if (a.dataset.go !== shownLoc) go(a.dataset.go, true)
})

document.addEventListener('keydown', e => {
  const t = e.target
  if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(t.tagName))) return
  if (e.ctrlKey || e.metaKey || e.altKey) return
  const key = keyName(e)
  if (key.length !== 1 && !NAMED_KEYS.has(key)) return
  if (PREVENT.has(key)) e.preventDefault()
  post('/key', { key })
})

connect()
