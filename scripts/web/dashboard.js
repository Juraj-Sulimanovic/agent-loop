// The supersprint dashboard page. It knows nothing of runs or tickets: it draws whatever screen the
// server sends (title, header lines, sections of rows with cells, tones, bars and children), and
// sends keys and clicks back. Plain JavaScript, no build step, nothing from the internet. Text from
// the run is only ever set with textContent.

'use strict'

const TONES = new Set(['accent', 'ok', 'warning', 'error', 'dim'])
const NAMED_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Shift+Tab', 'Enter', 'Escape', 'PageUp', 'PageDown', 'Home', 'End', 'Backspace'])
const PREVENT = new Set(['Tab', 'Shift+Tab', 'ArrowUp', 'ArrowDown', ' '])

let lastSeq = 0
let lastFocus = null
let tab = sessionStorage.getItem('supersprint-tab') || ''
let source = null
let retry = null

const $ = id => document.getElementById(id)

function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function toneClass(tone) {
  return TONES.has(tone) ? `tone-${tone}` : ''
}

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

function row(r, focus) {
  const wrap = el('div', 'item')
  const line = el('div', ['row', r.focusable ? 'focusable' : '', r.key === focus ? 'focused' : '', r.bar ? 'with-bar' : ''].filter(Boolean).join(' '))
  line.dataset.key = r.key
  line.appendChild(cells(r.cells))
  if (r.bar) line.appendChild(bar(r.bar))
  wrap.appendChild(line)
  if (r.children && r.children.length) {
    const kids = el('div', 'children')
    for (const c of r.children) kids.appendChild(row(c, focus))
    wrap.appendChild(kids)
  }
  return wrap
}

function render(screen) {
  document.title = screen.title ? `${screen.title} · supersprint` : 'supersprint'
  $('title').textContent = screen.title || 'supersprint'
  const header = $('header')
  header.replaceChildren(...(screen.header || []).map(line => {
    const div = el('div', 'line')
    div.appendChild(cells(line))
    return div
  }))
  const notice = $('notice')
  notice.textContent = screen.notice || ''
  notice.hidden = !screen.notice
  const sections = (screen.sections || []).map(s => {
    const sec = el('section', `section section-${String(s.key).replace(/[^a-z0-9_-]/gi, '')}`)
    if (s.title) sec.appendChild(el('h2', '', s.title))
    const rows = el('div', 'rows')
    for (const r of s.rows || []) rows.appendChild(row(r, screen.focus))
    sec.appendChild(rows)
    return sec
  })
  $('sections').replaceChildren(...sections)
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
    const focused = document.querySelector('.row.focused')
    if (focused) focused.scrollIntoView({ block: 'nearest' })
  }
}

function apply(data) {
  if (!data || typeof data.seq !== 'number' || !data.screen) return
  if (data.seq <= lastSeq) return
  lastSeq = data.seq
  render(data.screen)
}

function setStatus(text) {
  const s = $('status')
  if (s) s.textContent = text
}

function connect() {
  clearTimeout(retry)
  source = new EventSource(tab ? `/events?tab=${encodeURIComponent(tab)}` : '/events')
  source.onmessage = e => {
    let data
    try {
      data = JSON.parse(e.data)
    } catch {
      return
    }
    if (data.tab && data.tab !== tab) {
      tab = data.tab
      sessionStorage.setItem('supersprint-tab', tab)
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

async function post(path, body) {
  if (!tab) return
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ tab, ...body }),
    })
    if (res.ok) apply(await res.json())
  } catch {
    setStatus('reconnecting…')
  }
}

function keyName(e) {
  if (e.key === 'Tab' && e.shiftKey) return 'Shift+Tab'
  return e.key
}

// One listener for every row, on press rather than release: the rows are redrawn every second, and a
// click that straddles a redraw would land on a row that is gone.
$('sections').addEventListener('mousedown', e => {
  if (e.button !== 0) return
  const line = e.target.closest('.row.focusable')
  if (line && line.dataset.key) post('/click', { row: line.dataset.key })
})

document.addEventListener('keydown', e => {
  const t = e.target
  if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return
  if (e.ctrlKey || e.metaKey || e.altKey) return
  const key = keyName(e)
  if (key.length !== 1 && !NAMED_KEYS.has(key)) return
  if (PREVENT.has(key)) e.preventDefault()
  post('/key', { key })
})

connect()
