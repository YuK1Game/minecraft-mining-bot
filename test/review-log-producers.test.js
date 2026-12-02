'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { formatLogLine, parseLogLine } = require('../src/common/log-format')
const { createJournal, AGAIN_MS } = require('../src/modes/decision-journal')
const { createScheduler } = require('../src/common/runtime-scheduler')
const { createRuntimePorts } = require('../src/runtime/runtime-ports')

test('decision metadata crosses runtime ports intact and stays judgment even when its reason names combat or errors', () => {
  const rows = []
  const host = { log: (message, options) => rows.push(parseLogLine(formatLogLine(message, options))) }
  const ports = createRuntimePorts({ host })
  let now = 1000
  const journal = createJournal({ shared: {}, log: ports.host.log, now: () => now })
  const text = 'クリーパーとの戦闘を避け、前回の採掘失敗とは別の経路を試します'
  journal.note('遠征', 'goal#123|retreat', text)
  now += AGAIN_MS
  journal.note('遠征', 'goal#123|retreat', text)
  assert.equal(rows.length, 2)
  for (const row of rows) {
    assert.deepEqual([row.level, row.category], ['INFO', 'planning'])
    assert.deepEqual(JSON.parse(row.message.split(' context=')[1]), { lane: '遠征', key: 'goal#123|retreat' })
  }
})

test('a caught scheduler exception logs full error details without changing retry throttling', () => {
  const rows = []
  let tick
  const scheduler = createScheduler({
    log: (message, options) => rows.push(parseLogLine(formatLogLine(message, options))),
    now: () => 1000,
    setIntervalImpl: fn => { tick = fn; return { unref () {} } },
    clearIntervalImpl: () => {}
  })
  const error = Object.assign(new Error('詳細'.repeat(150) + ' 診断用の末尾'), { code: 'ETASK' })
  const task = scheduler.every('player-work', 100, () => { throw error })
  tick(); tick()
  assert.equal(task.errors(), 2)
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].level, rows[0].category], ['ERROR', 'system'])
  const details = JSON.parse(rows[0].message.split(' context=')[1])
  assert.equal(details.task, 'player-work')
  assert.equal(details.error.code, 'ETASK')
  assert.ok(details.error.message.endsWith('診断用の末尾'))
  scheduler.disposeAll()
})
