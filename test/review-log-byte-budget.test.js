'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { formatLogLine, parseLogLine, MAX_LINE_BYTES } = require('../src/common/log-format')

function details (line) {
  assert.ok(Buffer.byteLength(line) <= MAX_LINE_BYTES)
  assert.equal(Buffer.from(line).toString('utf8'), line)
  assert.doesNotMatch(line, /SECRET_VALUE/)
  const parsed = JSON.parse(line.split(' context=')[1])
  assert.deepEqual(JSON.parse(parseLogLine(line).message.split(' context=')[1]), parsed)
  return parsed
}

test('overflow from UTF-8 bytes and JSON escaping drops whole optional fields, never the error or JSON delimiter', () => {
  for (const unit of ['日', '"', '\\', '😀']) {
    const error = Object.assign(new Error('primary failure'), { code: 'EACCES' })
    error.stack = '失敗 ' + '/directory'.repeat(120)
    const context = { lane: '地形', body: unit.repeat(34000 / unit.length), count: 5, token: 'SECRET_VALUE' }
    const value = details(formatLogLine('保存失敗', { error, context }))
    assert.equal(value.error.stack, error.stack)
    assert.equal(value.error.code, 'EACCES')
    assert.equal(value.lane, '地形')
    assert.equal(value.body, undefined)
    assert.equal(value.count, 5)
    assert.equal(value.token, '[redacted]')
    assert.equal(value.truncated, true)
  }
})

test('oversized message and error preserve a parseable context with the primary code', () => {
  const error = Object.assign(new Error('read failed'), { code: 'EIO' })
  error.stack = '深'.repeat(30000)
  const value = details(formatLogLine('😀'.repeat(24000), { error, context: { apiKey: 'SECRET_VALUE' } }))
  assert.equal(value.error.code, 'EIO')
  assert.equal(value.error.message, 'read failed')
  assert.equal(value.truncated, true)
})

test('an exact-fit structured line stays intact and the next byte never breaks its JSON', () => {
  const record = data => formatLogLine('exact', { context: { id: 42, data } })
  const data = 'x'.repeat(MAX_LINE_BYTES - Buffer.byteLength(record('')))
  const exact = record(data)
  assert.equal(Buffer.byteLength(exact), MAX_LINE_BYTES)
  assert.deepEqual(details(exact), { id: 42, data })
  assert.deepEqual(details(record(data + 'x')), { id: 42, truncated: true })
})
