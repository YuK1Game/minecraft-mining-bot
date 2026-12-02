'use strict'

;(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../src/common/log-format'))
  else {
    root.BotLogView = factory(root.BotLogFormat)
    if (root.document) root.BotLogView.createLogPanel({ document: root.document, EventSource: root.EventSource })
  }
})(typeof globalThis === 'object' ? globalThis : this, function ({ LEVELS, CATEGORIES, parseLogLine, sanitizeLogText }) {
  const LEVEL_NAMES = { DEBUG: '詳細', INFO: '情報', WARN: '警告', ERROR: 'エラー' }
  const MAX_ROWS = 1500, MAX_LINE_CHARS = 64 * 1024

  function repeatBody (entry, context) {
    // Only these observed, high-frequency combat diagnostics are metrics for
    // one bound actor/claim. Never erase numbers in ordinary work messages:
    // they can be coordinates, inventory counts, target IDs or result codes.
    if (entry.level !== 'DEBUG' || entry.category !== 'combat' ||
      !/^(?:戦闘接近|戦闘スライス|間合いの取り直し|矢の誤差):/.test(entry.body)) return entry.body
    let binding
    try { binding = JSON.parse(context) } catch { return entry.body }
    const identified = ['claimId', 'runtimeId', 'targetRuntimeId', 'uniqueId', 'targetUniqueId', 'operationId']
      .some(key => typeof binding?.[key] === 'string' && binding[key].length > 0 || typeof binding?.[key] === 'number' && Number.isFinite(binding[key]))
    if (!identified) return entry.body
    return entry.body.replace(/(\b(?:distance|gap|draw|dy|side|along|lead|hits|shots|step)=)-?\d+(?:\.\d+)?(?:\/\d+)?(?=(?:ms|m)?(?:\s|$))/g, '$1#')
  }

  function createLogPanel ({ document, EventSource = null, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    const $ = id => document.getElementById(id)
    const host = $('log-view'), category = $('log-category'), level = $('log-level'), search = $('log-search'), follow = $('follow-log')
    if (!host || !category || !level || !search || !follow) return null
    const rows = [], listeners = []
    let pending = [], timer = null, source = null, closed = false
    const node = (tag, className, text) => {
      const element = document.createElement(tag)
      element.className = className
      if (text !== undefined) element.textContent = text
      return element
    }
    const set = (id, text) => { const element = $(id); if (element) element.textContent = text }
    const on = (element, event, handler) => { element.addEventListener(event, handler); listeners.push(() => element.removeEventListener(event, handler)) }
    const visible = row => (category.value === 'all' || row.category === category.value) &&
      (level.value === 'all' || row.level === level.value) &&
      (!search.value || row.text.toLocaleLowerCase().includes(search.value.toLocaleLowerCase()))
    const count = () => set('log-count', `表示 ${rows.filter(visible).length.toLocaleString('ja-JP')} 行 / 保持 ${rows.length.toLocaleString('ja-JP')} 行`)

    for (const [value, label] of Object.entries(CATEGORIES)) {
      const option = node('option', '', label); option.value = value; category.append(option)
    }
    for (const value of LEVELS) {
      const option = node('option', '', `${value} · ${LEVEL_NAMES[value]}`); option.value = value; level.append(option)
    }

    function refresh () {
      for (const row of rows) row.element.hidden = !visible(row)
      count()
      if (follow.checked) host.scrollTop = 0
    }
    function update (row, entry) {
      row.text = entry.text
      row.at.textContent = entry.time
      row.at.title = entry.timestamp ?? ''
      row.body.textContent = entry.body
      row.element.title = entry.text
      row.element.hidden = !visible(row)
    }
    function flush () {
      if (timer !== null) clearTimer(timer)
      timer = null
      if (closed || !pending.length) return
      $('log-placeholder')?.remove()
      const scrollTop = host.scrollTop, scrollHeight = host.scrollHeight, fragment = document.createDocumentFragment()
      for (const raw of pending) {
        const text = sanitizeLogText(raw)
        const entry = { ...parseLogLine(text), text }
        const contextAt = entry.message.indexOf(' context={')
        const context = contextAt < 0 ? '' : entry.message.slice(contextAt + ' context='.length)
        entry.body = contextAt < 0 ? entry.message : entry.message.slice(0, contextAt)
        // Keep incidents and identities distinct, including nested context
        // fields. Exact repetitions may share a row; selected DEBUG metrics
        // may vary only while their full context remains identical.
        const day = entry.timestamp?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? ''
        const shape = [entry.level, entry.category, day, repeatBody(entry, context), context].join('\0')
        const last = rows[rows.length - 1]
        if (entry.level !== 'WARN' && entry.level !== 'ERROR' && last?.shape === shape) {
          update(last, entry)
          last.repeat.textContent = `×${++last.count}`
          last.repeat.hidden = false
          continue
        }
        const element = node('div', `log-line level-${entry.level.toLowerCase()} category-${entry.category}`)
        const at = node('time', 'log-time mono'), body = node('span', ''), repeat = node('b', 'log-repeat', '')
        const badge = node('span', `log-level ${entry.level.toLowerCase()}`, entry.level)
        badge.title = LEVEL_NAMES[entry.level]
        const cell = node('span', 'log-text')
        repeat.hidden = true; cell.append(body, repeat)
        element.append(at, badge, node('span', `log-kind ${entry.category}`, CATEGORIES[entry.category]), cell)
        const row = { element, at, body, repeat, shape, count: 1, level: entry.level, category: entry.category }
        update(row, entry); rows.push(row); fragment.prepend(element)
      }
      pending = []
      host.prepend(fragment)
      while (rows.length > MAX_ROWS) rows.shift().element.remove()
      count()
      host.scrollTop = follow.checked ? 0 : scrollTop + host.scrollHeight - scrollHeight
    }
    function push (...values) {
      if (closed) return
      for (const value of values) {
        if (typeof value !== 'string') continue
        pending.push(value.slice(0, MAX_LINE_CHARS))
        if (pending.length >= MAX_ROWS) flush()
      }
      if (pending.length && timer === null) timer = setTimer(flush, 100)
    }
    function destroy () {
      if (closed) return
      closed = true
      if (timer !== null) clearTimer(timer)
      timer = null; pending = []
      source?.close()
      for (const remove of listeners) remove()
    }
    on(category, 'change', refresh); on(level, 'change', refresh)
    on(search, 'input', refresh); on(follow, 'change', refresh)
    if (typeof EventSource === 'function') {
      source = new EventSource('/api/logs/stream')
      source.onopen = () => { set('log-status', '受信中'); $('log-dot').className = 'log-dot live' }
      source.onmessage = event => { try { push(JSON.parse(event.data)) } catch {} }
      source.onerror = () => { set('log-status', '再接続中…'); $('log-dot').className = 'log-dot' }
    } else set('log-status', 'このブラウザーでは表示できません')
    return { push, flush, refresh, destroy }
  }
  return { createLogPanel }
})
