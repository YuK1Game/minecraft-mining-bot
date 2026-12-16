'use strict'

// One contract for terminal output, bot.log and the dashboard. This module is
// also served at a fixed dashboard URL; it has no Node-only dependencies.
;(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./log-labels'))
  else root.BotLogFormat = factory(root.BotLogLabels)
})(typeof globalThis === 'object' ? globalThis : this, function ({ LEVELS, CATEGORIES, classifyLegacyMessage }) {
  const MAX_LINE_BYTES = 60 * 1024 // Leave room below live-log's 64 KiB bound.
  const TRUNCATED = ' … [truncated]'
  const categoryIds = Object.fromEntries(Object.entries(CATEGORIES).map(([id, label]) => [label, id]))
  const sensitiveKey = /^(?:authorization|proxy[-_]authorization|password|passwd|secret|client[-_]?secret|access[-_]?token|refresh[-_]?token|id[-_]?token|token|api[-_]?key|x[-_]api[-_]key|user[-_]?code|device[-_]?code|cookie|set[-_]cookie|aws[-_]?secret[-_]?access[-_]?key)$/i
  const assignment = /\b(?:authorization|proxy[-_]authorization|password|passwd|secret|client[-_]?secret|access[-_]?token|refresh[-_]?token|id[-_]?token|token|api[-_]?key|x[-_]api[-_]key|user[-_]?code|device[-_]?code|cookie|set[-_]cookie|aws[-_]?secret[-_]?access[-_]?key)\b(?:\\*["'])?\s*[:=]\s*/gi

  // A quoted password may contain escaped quotes. In a JSON string its quote
  // delimiters are escaped too: "value", \"value\", \\\"value\\\", ... .
  // Scan once and retain only the delimiter's escaping, never a secret suffix.
  function redactAssignments (text) {
    const chunks = []
    let copied = 0, match, scanned = 0, slashes = 0, doubleQuoteEscaping = null
    assignment.lastIndex = 0
    while ((match = assignment.exec(text))) {
      const start = assignment.lastIndex
      // JSON doubles backslashes but leaves apostrophes unchanged. Remember
      // the enclosing double-quote layer to interpret single-quoted values.
      for (; scanned < start; scanned++) {
        if (text[scanned] === '\\') { slashes++; continue }
        if (text[scanned] === '"') doubleQuoteEscaping = slashes
        slashes = 0
      }
      let quoteAt = start
      while (text[quoteAt] === '\\') quoteAt++
      const quote = text[quoteAt]
      let end, replacement
      if (quote === '"' || quote === "'") {
        const escaping = quoteAt - start
        const unit = quote === "'" && doubleQuoteEscaping !== null ? 2 * (doubleQuoteEscaping + 1) : escaping + 1
        const modulus = 2 * unit
        let slashRun = 0, closing = -1
        for (let i = quoteAt + 1; i < text.length; i++) {
          if (text[i] === '\\') { slashRun++; continue }
          if (text[i] === quote && slashRun % modulus === escaping) { closing = i; break }
          slashRun = 0
        }
        const delimiter = '\\'.repeat(escaping) + quote
        // Close an unfinished credential quote in the replacement too. This
        // keeps the sanitized value stable after JSON.stringify escapes it.
        replacement = delimiter + '[redacted]' + delimiter
        end = closing < 0 ? text.length : closing + 1
      } else {
        end = start
        // Already-masked scalars must remain unchanged when the parser sees a
        // serialized context again. Do not accept a placeholder plus a suffix.
        const maskedEnd = start + '[redacted]'.length
        if (text.startsWith('[redacted]', start) && (maskedEnd === text.length || /[\s,;&}\]"'\\]/.test(text[maskedEnd]))) end = maskedEnd
        else {
          const scheme = /authorization/i.test(match[0]) ? /^(?:Basic|Bearer)\s+/i.exec(text.slice(start)) : null
          if (scheme) end += scheme[0].length
          while (end < text.length && !/[\s,;&}"']/.test(text[end])) end++
        }
        if (end === start) continue
        replacement = '[redacted]'
      }
      chunks.push(text.slice(copied, start), replacement)
      copied = end
      assignment.lastIndex = end
    }
    return chunks.length ? chunks.join('') + text.slice(copied) : text
  }

  function rawText (value, maximum) {
    let text
    try { text = String(value ?? '') } catch { text = '[unprintable]' }
    if (text.length <= maximum) return { text, consumed: text.length, truncated: false }
    let end = maximum
    // Do not expose a partial JWT or other credential because its terminator
    // fell outside the work budget. Discard the last incomplete token entirely.
    while (end > 0 && !/[\s"'<>;,=&{}\[\]]/.test(text[end - 1])) end--
    return { text: text.slice(0, end), consumed: maximum, truncated: true }
  }

  function normalizeText (text) {
    // Excluding ESC from an OSC body avoids rescanning every suffix of an
    // unterminated sequence such as repeated ESC]. Normalize before redacting:
    // removing an invisible character can otherwise reveal an unmasked token.
    return text
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
      .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/\u00a7[0-9a-z]/gi, '')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\ufffd')
  }

  function sanitizeText (text) {
    // Error stacks remain readable as literal \\n and cannot forge log rows.
    return redactAssignments(normalizeText(text)
      .replace(/\bBearer\s+[^\s"'<>\\]+/gi, 'Bearer [redacted]')
      .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted token]'))
      .replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
      .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  }

  function sanitizeLogText (value) {
    const raw = rawText(value, MAX_LINE_BYTES)
    return sanitizeText(raw.text) + (raw.truncated ? TRUNCATED : '')
  }

  // This module also runs in the dashboard: avoid Buffer and allocating a
  // second copy of every long context just to measure its UTF-8 size.
  function byteWidth (character) {
    const cp = character.codePointAt(0)
    return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
  }

  function byteLength (text) {
    let bytes = 0
    for (const character of text) bytes += byteWidth(character)
    return bytes
  }

  // The traversal budget counts input characters, not the encoded bytes of
  // escaped JSON. On overflow keep whole fields instead of slicing a token,
  // a surrogate pair or the closing braces off the end of the record.
  function boundedRecord (prefix, fields) {
    const line = prefix + ' context=' + JSON.stringify(fields)
    if (line.length * 3 <= MAX_LINE_BYTES || (line.length <= MAX_LINE_BYTES && byteLength(line) <= MAX_LINE_BYTES)) return line
    const start = ' context={', end = '"truncated":true}'
    let remaining = MAX_LINE_BYTES - start.length - end.length
    const parts = []
    function append (key, value, reserve = 0) {
      const part = JSON.stringify(key) + ':' + JSON.stringify(value) + ','
      if (part.length > remaining - reserve) return false
      const bytes = byteLength(part)
      if (bytes > remaining - reserve) return false
      parts.push(part)
      remaining -= bytes
      return true
    }
    // Keep room for the timestamp, level, category and start of the message.
    if (Object.hasOwn(fields, 'error') && !append('error', fields.error, 512)) {
      const summary = { truncated: true }
      for (const key of ['name', 'code', 'message', 'stack']) {
        const field = fields.error?.[key]
        if (typeof field === 'string') summary[key] = boundedText(field, 1024)
        else if (typeof field === 'number') summary[key] = field
      }
      append('error', typeof fields.error === 'string' ? boundedText(fields.error, 1024) : summary)
    }
    const message = boundedText(prefix, remaining)
    remaining -= byteLength(message)
    for (const [key, value] of Object.entries(fields)) {
      if (key !== 'error' && key !== 'truncated') append(key, value)
    }
    return message + start + parts.join('') + end
  }

  function boundedText (text, maximum = MAX_LINE_BYTES) {
    if (text.length * 3 <= maximum) return text
    let bytes = 0, index = 0, cut = 0
    // Count UTF-8 bytes without cutting a surrogate pair (Windows/Japanese
    // logs regularly contain multibyte text and emoji).
    const markerBytes = 16 // UTF-8 bytes in TRUNCATED.
    for (const character of text) {
      bytes += byteWidth(character)
      index += character.length
      if (bytes <= maximum - markerBytes) cut = index
      if (bytes > maximum) return text.slice(0, cut) + TRUNCATED
    }
    return text
  }

  function detailsValue (value, budget) {
    const ancestors = new Set()
    function textValue (value) {
      if (budget.chars <= 0) return '[truncated]'
      const raw = rawText(value, budget.chars)
      budget.chars -= raw.consumed
      return sanitizeText(raw.text) + (raw.truncated ? TRUNCATED : '')
    }
    function visit (item, depth) {
      if (depth > 6 || budget.nodes-- <= 0) return '[truncated]'
      if (typeof item === 'string' || typeof item === 'bigint') return textValue(item)
      if (item === null || typeof item === 'boolean') return item
      if (typeof item === 'number') return Number.isFinite(item) ? item : String(item)
      if (typeof item === 'undefined') return null
      if (typeof item !== 'object') return textValue(item)
      if (ancestors.has(item)) return '[circular]'
      ancestors.add(item)
      try {
        if (item instanceof Date) return Number.isFinite(item.getTime()) ? item.toISOString() : 'Invalid Date'
        if (Array.isArray(item)) {
          const result = []
          for (let i = 0; i < Math.min(item.length, 64); i++) {
            if (budget.nodes <= 0 || budget.chars <= 0) { result.push('[truncated]'); return result }
            const descriptor = Object.getOwnPropertyDescriptor(item, String(i))
            result.push(descriptor && !Object.hasOwn(descriptor, 'value') ? '[accessor]' : visit(descriptor?.value, depth + 1))
          }
          if (item.length > 64) result.push('[truncated]')
          return result
        }
        const result = {}
        // Error properties are non-enumerable; retain the useful diagnostic
        // fields deliberately, including nested causes and OS error codes.
        const keys = item instanceof Error
          ? [...new Set(['name', 'message', 'code', 'cause', 'stack', ...Object.keys(item)])]
          : Object.keys(item)
        for (const key of keys.slice(0, 64)) {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
          // Charge keys before retrieving values or sanitizing their strings.
          if (budget.nodes <= 0 || budget.chars < key.length) { result.truncated = true; break }
          budget.chars -= key.length
          const safeKey = sanitizeText(key)
          if (safeKey === '__proto__' || safeKey === 'constructor' || safeKey === 'prototype') continue
          let child
          const descriptor = Object.getOwnPropertyDescriptor(item, key)
          // V8 exposes Error.stack as a lazy accessor on current Node releases.
          // Read this diagnostic field deliberately, without invoking arbitrary
          // context getters. A custom throwing stack must not break logging.
          if (item instanceof Error && key === 'stack') {
            try { child = item.stack } catch { child = '[unreadable stack]' }
          } else if (descriptor && !Object.hasOwn(descriptor, 'value')) child = '[accessor]'
          else if (descriptor) child = descriptor.value
          else if (item instanceof Error && key === 'name') child = item.name
          else continue
          result[safeKey] = sensitiveKey.test(safeKey) ? '[redacted]' : visit(child, depth + 1)
        }
        if (keys.length > 64) result.truncated = true
        return result
      } catch { return '[unreadable]' } finally { ancestors.delete(item) }
    }
    return visit(value, 0)
  }

  function normalizeLevel (value, fallback = 'INFO') {
    const level = typeof value === 'string' ? value.toUpperCase() : ''
    return LEVELS.includes(level) ? level : fallback
  }

  function normalizeCategory (value, fallback = 'system') {
    if (typeof value !== 'string') return fallback
    return Object.hasOwn(CATEGORIES, value) ? value : Object.hasOwn(categoryIds, value) ? categoryIds[value] : fallback
  }

  function formatLogLine (message, options = {}) {
    if (!options || typeof options !== 'object') options = {}
    // One input-work budget across context, error and causes. Final UTF-8
    // truncation alone cannot prevent a large intermediate serialization.
    const budget = { chars: MAX_LINE_BYTES, nodes: 512 }
    let error = options.error
    if (message instanceof Error) {
      error ??= message
      try { message = `${message.name}: ${message.message}` } catch { message = 'Error: [unreadable message]' }
    } else if (message && typeof message === 'object') message = JSON.stringify(detailsValue(message, budget))
    const text = sanitizeLogText(message)
    const inferred = classifyLegacyMessage(text)
    const level = normalizeLevel(options.level, error != null ? 'ERROR' : inferred.level)
    const category = normalizeCategory(options.category, inferred.category)
    const at = options.now instanceof Date ? options.now.getTime() : options.now
    const millis = Number.isFinite(at) && Math.abs(at) < 8.64e15 - 32400000 ? at : Date.now()
    const stamp = new Date(millis + 32400000).toISOString().slice(0, 23).replace('T', ' ') + ' JST'
    const prefix = `[${stamp}] [${level}] [${CATEGORIES[category]}] ${text}`
    if (options.context != null || error != null) {
      // Keep the primary failure before optional, potentially large context,
      // both in the traversal budget and in the final UTF-8 output order.
      const safe = error == null ? {} : { error: detailsValue(error, budget) }
      const context = options.context && typeof options.context === 'object' && !Array.isArray(options.context)
        ? detailsValue(options.context, budget)
        : options.context == null ? {} : { value: detailsValue(options.context, budget) }
      const fields = context && typeof context === 'object' ? context : { value: context }
      for (const [key, value] of Object.entries(fields)) if (key !== 'error' || error == null) safe[key] = value
      return boundedRecord(prefix, safe)
    }
    return boundedText(prefix)
  }

  function parseLogLine (line) {
    const text = sanitizeLogText(line)
    const formatted = /^\[(\d{4}-\d{2}-\d{2} (\d{2}:\d{2}:\d{2}\.\d{3}) JST)\] \[(DEBUG|INFO|WARN|ERROR)\] \[([^\]]{1,30})\] ?(.*)$/.exec(text)
    if (formatted) {
      const known = Object.hasOwn(categoryIds, formatted[4]) || Object.hasOwn(CATEGORIES, formatted[4])
      return { timestamp: formatted[1], time: formatted[2], level: formatted[3], category: normalizeCategory(formatted[4]), message: (known ? '' : `[${formatted[4]}] `) + formatted[5], legacy: false }
    }
    // Read historical files without rewriting them or guessing a missing date.
    const legacy = /^\s*\[?((?:\d{2}\/\d{2}\s+)?(\d{2}:\d{2}:\d{2}(?:\.\d+)?) JST)\]?\s*/.exec(text)
    const message = legacy ? text.slice(legacy[0].length) : text
    return { timestamp: legacy?.[1] ?? null, time: legacy?.[2] ?? '', ...classifyLegacyMessage(message), message, legacy: true }
  }

  return { LEVELS, CATEGORIES, MAX_LINE_BYTES, classifyLegacyMessage, formatLogLine, parseLogLine, sanitizeLogText }
})
