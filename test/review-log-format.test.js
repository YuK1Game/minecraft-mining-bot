'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { EventEmitter } = require('node:events')
const { formatLogLine, parseLogLine, sanitizeLogText, MAX_LINE_BYTES } = require('../src/common/log-format')
const { createBotLog } = require('../src/host/bot-log')
const { streamLog } = require('../scripts/lib/log-stream')
const now = Date.UTC(2026, 11, 2, 15, 0, 0, 1)

test('explicit severity and category survive contradictory words in message and context', () => {
  const text = '判断: 前回の採掘失敗後、クリーパーから離れる別経路を選びます'
  const line = formatLogLine(text, { level: 'info', category: 'planning', now, context: { reason: 'ERROR_COMBAT_MINING' } })
  const record = parseLogLine(line)
  assert.deepEqual([record.timestamp, record.time, record.level, record.category, record.legacy], ['2026-12-03 00:00:00.001 JST', '00:00:00.001', 'INFO', 'planning', false])
  assert.ok(record.message.startsWith(text))
  const failure = parseLogLine(formatLogLine('処理結果', { level: 'ERROR', category: 'combat', now }))
  assert.deepEqual([failure.level, failure.category], ['ERROR', 'combat'])
})

test('old timestamps and unlabeled text retain their available time without inventing dates', () => {
  assert.deepEqual(parseLogLine('[07:14:47.301 JST] 判断: 採掘へ向かいます'), {
    timestamp: '07:14:47.301 JST', time: '07:14:47.301', level: 'INFO', category: 'planning', message: '判断: 採掘へ向かいます', legacy: true
  })
  assert.equal(parseLogLine('07:15:00 JST 露天掘りを開始').time, '07:15:00')
  assert.equal(parseLogLine('plain unknown message').timestamp, null)
})

test('multiline errors and ANSI formatting cannot inject physical log records', () => {
  const line = formatLogLine('\u001b[31m開始\u001b[0m\n[ERROR] 偽装\r\n§a本文\t末尾', { category: 'system', now })
  assert.ok(!/[\r\n\t\u001b\u00a7]/.test(line))
  assert.match(line, /開始\\n\[ERROR\] 偽装\\r\\n本文\\t末尾$/)
  assert.equal(parseLogLine(line).level, 'INFO')
})

test('error causes, BigInt and circular context remain diagnostic while credentials are redacted', () => {
  const cause = Object.assign(new Error('Bearer secret-bearer-value'), { code: 'EACCES' })
  const error = new Error('request access_token=secret-query-value', { cause })
  const context = { runtimeId: 12345678901234567890n, token: 'secret-token-value', user_code: 'secret-user-code', note: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.signature' }
  context.self = context
  const line = formatLogLine('通信に失敗', { category: 'connection', now, error, context })
  for (const secret of ['secret-bearer-value', 'secret-query-value', 'secret-token-value', 'secret-user-code', 'eyJhbGciOiJub25lIn0']) assert.ok(!line.includes(secret), secret)
  const details = JSON.parse(line.split(' context=')[1])
  assert.equal(details.runtimeId, '12345678901234567890')
  assert.equal(details.self, '[circular]')
  assert.equal(details.error.name, 'Error')
  assert.equal(details.error.cause.code, 'EACCES')
  assert.match(details.error.stack, /review-log-format/)
  assert.equal(parseLogLine(line).level, 'ERROR')
  assert.deepEqual(JSON.parse(parseLogLine(line).message.split(' context=')[1]), details, 'parsing must not corrupt JSON or re-redact placeholders')
})

test('context serialization handles accessors, sparse arrays and repeated shared objects without side effects', () => {
  let read = 0
  const shared = { count: 2 }
  const context = { first: shared, second: shared, sparse: [] }
  Object.defineProperty(context, 'secretGetter', { enumerable: true, get: () => { read++; throw new Error('do not call') } })
  context.sparse[100000000] = 'far'
  const details = JSON.parse(formatLogLine('詳細', { now, context }).split(' context=')[1])
  assert.equal(read, 0)
  assert.deepEqual(details.first, details.second)
  assert.equal(details.secretGetter, '[accessor]')
  assert.equal(details.sparse.length, 65)
  assert.equal(details.sparse.at(-1), '[truncated]')
})

test('quoted credentials redact escaped quote suffixes and remain stable through JSON escaping layers', () => {
  for (const source of ['password="alpha beta"', 'password="abc\\"SECRETTAIL"', "access_token='abc\\'SECRETTAIL'", 'password="SECRETTAIL', 'password=[redacted]SECRETSUFFIX']) {
    let note = source
    for (let layer = 0; layer < 4; layer++) {
      const line = formatLogLine('詳細', { now, context: { note, unaffected: 'ordinary value' } })
      assert.doesNotMatch(line, /alpha beta|SECRETTAIL|SECRETSUFFIX/)
      assert.equal(sanitizeLogText(line), line, `repeated redaction at JSON layer ${layer}`)
      const original = JSON.parse(line.split(' context=')[1])
      const parsed = JSON.parse(parseLogLine(line).message.split(' context=')[1])
      assert.deepEqual(parsed, original)
      assert.equal(parsed.unaffected, 'ordinary value')
      note = JSON.stringify(note)
    }
  }
})

test('control normalization happens before credential redaction in messages, keys and details', () => {
  for (const message of ['Bearer\u200b secret-hidden', 'access_token\u0000=secret-hidden', 'pass\u200bword=secret-hidden']) {
    const line = formatLogLine(message, { now, context: { note: message, 'access_\u200btoken': 'secret-key-value' } })
    assert.doesNotMatch(line, /secret-hidden|secret-key-value/)
    assert.equal(sanitizeLogText(line), line)
    assert.equal(JSON.parse(line.split(' context=')[1]).access_token, '[redacted]')
  }
})

test('one cumulative detail budget bounds large fields and preserves the primary error before optional context', () => {
  const context = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`field${index}`, { details: 'x'.repeat(60000) }]))
  const error = Object.assign(new Error('primary failure', { cause: Object.assign(new Error('root cause'), { code: 'EACCES' }) }), { code: 'SAVE_FAILED' })
  const line = formatLogLine('失敗', { now, error, context })
  assert.ok(Buffer.byteLength(line) <= MAX_LINE_BYTES)
  const details = JSON.parse(line.split(' context=')[1])
  assert.equal(Object.keys(details)[0], 'error')
  assert.equal(details.error.code, 'SAVE_FAILED')
  assert.equal(details.error.cause.code, 'EACCES')
  assert.match(details.error.stack, /review-log-format/)
  assert.ok(Object.keys(details).length < 6)
  assert.equal(details.truncated, true)
  const largeKey = 'k'.repeat(MAX_LINE_BYTES + 1)
  const bounded = JSON.parse(formatLogLine('key budget', { now, context: { [largeKey]: 'must-not-be-visited' } }).split(' context=')[1])
  assert.deepEqual(bounded, { truncated: true })
})

test('primitive descendants consume the node budget and truncated text never reveals partial credentials or broken Unicode', () => {
  const line = formatLogLine('node budget', { now, context: { rows: Array.from({ length: 64 }, () => Array(64).fill(7)) } })
  const details = JSON.parse(line.split(' context=')[1])
  assert.ok(details.rows.flat().filter(value => value === 7).length <= 512)
  assert.match(line, /truncated/)
  for (const message of [
    'prefix password="' + 'SECRETSUFFIX'.repeat(MAX_LINE_BYTES),
    'prefix Bearer ' + 'SECRETSUFFIX'.repeat(MAX_LINE_BYTES),
    'prefix eyJ' + 'A'.repeat(MAX_LINE_BYTES * 2) + '.e30.signature'
  ]) {
    const limited = formatLogLine(message, { now })
    assert.doesNotMatch(limited, /SECRETSUFFIX|eyJA/)
    assert.match(limited, /truncated/)
    assert.ok(Buffer.byteLength(limited) <= MAX_LINE_BYTES)
  }
  const unicode = formatLogLine('valid😀 broken\uD83D end\uDC00', { now })
  assert.match(unicode, /valid😀/)
  assert.equal(Buffer.from(unicode).toString('utf8'), unicode)
})

test('malformed repeated OSC sequences remain bounded and complete OSC formatting is removed', () => {
  const line = formatLogLine('\u001b]'.repeat(12000) + 'body', { now })
  assert.doesNotMatch(line, /\u001b/)
  assert.match(line, /body$/)
  assert.equal(sanitizeLogText('\u001b]title\u0007message\u001b]title\u001b\\after'), 'messageafter')
})

test('the byte limit keeps fitting lines and marks only actual overflows', () => {
  const headerBytes = Buffer.byteLength(formatLogLine('', { now }))
  const exact = formatLogLine('a'.repeat(MAX_LINE_BYTES - headerBytes), { now })
  assert.equal(Buffer.byteLength(exact), MAX_LINE_BYTES)
  assert.ok(!exact.includes('[truncated]'))
  const exceeded = formatLogLine('😀'.repeat(MAX_LINE_BYTES), { now })
  assert.ok(Buffer.byteLength(exceeded) <= MAX_LINE_BYTES)
  assert.match(exceeded, /\[truncated\]$/)
  assert.equal(Buffer.from(exceeded).toString('utf8'), exceeded)
})

test('unsupported metadata cannot create arbitrary category headers', () => {
  for (const category of ['constructor', '__proto__', 'unknown\n[ERROR]', {}, null]) {
    assert.equal(parseLogLine(formatLogLine('plain message', { category, now })).category, 'system')
  }
  assert.equal(parseLogLine(formatLogLine('detail', { level: 'warning', category: '収納', now })).category, 'storage')
})

test('a real bot file record reaches SSE with its original category, error and JST timestamp', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'log-pipeline-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const filename = path.join(dir, 'bot.log')
  const output = []
  const bot = createBotLog({ file: filename, now: () => now, output: line => output.push(line) })
  bot.log.warn('接続を再試行します', { category: 'connection', error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) })
  await bot.liveLog.close()
  const request = new EventEmitter(), response = new EventEmitter()
  request.socket = { setTimeout () {} }
  response.writeHead = () => {}
  let received
  const ready = new Promise(resolve => { received = resolve })
  response.write = text => { if (text.startsWith('data:')) received(JSON.parse(text.slice(6).trim())); return true }
  response.end = () => response.emit('close')
  response.destroy = response.end
  const stop = streamLog({ filename, request, response, intervalMs: 10 })
  t.after(stop)
  let timeout
  t.after(() => clearTimeout(timeout))
  const raw = await Promise.race([ready, new Promise((resolve, reject) => { timeout = setTimeout(() => reject(new Error('SSE did not emit the file record')), 3000) })])
  assert.equal(raw, output[0])
  const record = parseLogLine(raw)
  assert.deepEqual([record.level, record.category, record.time], ['WARN', 'connection', '00:00:00.001'])
  assert.match(record.message, /ETIMEDOUT/)
})
