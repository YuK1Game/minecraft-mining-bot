'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createBotLog } = require('../src/host/bot-log')

test('createBotLog writes JST-formatted lines to output and liveLog file', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-log-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'bot.log')
  const output = []
  const { log, liveLog } = createBotLog({
    file,
    now: () => Date.UTC(2026, 10, 25, 2, 45, 0, 123),
    output: line => output.push(line)
  })
  log('Bot の作業ログ')
  await liveLog.close()
  assert.deepEqual(output, ['[2026-11-25 11:45:00.123 JST] [INFO] [システム] Bot の作業ログ'])
  assert.equal((await fs.readFile(file, 'utf8')).trim(), output[0])
})

test('file and terminal preserve long messages, structured errors and explicit labels', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-log-details-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'bot.log'), output = []
  const { log, liveLog } = createBotLog({ file, output: line => output.push(line), now: () => Date.UTC(2026, 11, 2, 16) })
  const error = Object.assign(new Error('応答を受信できませんでした'), { code: 'ETIMEDOUT' })
  log.warn('接続の再試行: ' + 'あ'.repeat(250) + ' 末尾も保持', { category: 'connection', error })
  await liveLog.close()
  assert.equal(await fs.readFile(file, 'utf8'), output[0] + '\n')
  assert.match(output[0], /^\[2026-12-03 01:00:00\.000 JST\] \[WARN\] \[接続\]/)
  assert.match(output[0], /末尾も保持/)
  const context = JSON.parse(output[0].split(' context=')[1])
  assert.equal(context.error.code, 'ETIMEDOUT')
  assert.match(context.error.stack, /応答を受信できませんでした/)
})

test('oversized UTF-8 records are explicitly shortened and still reach the bounded file sink', async t => {
  const { MAX_LINE_BYTES } = require('../src/common/log-format')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-log-limit-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'bot.log')
  const { log, liveLog } = createBotLog({ file, output: () => {} })
  const line = log('日本語😀'.repeat(16000), { category: 'system' })
  await liveLog.close()
  assert.ok(Buffer.byteLength(line) <= MAX_LINE_BYTES)
  assert.match(line, /\[truncated\]$/)
  assert.ok(!line.includes('\ufffd'))
  assert.equal(await fs.readFile(file, 'utf8'), line + '\n')
  assert.equal(liveLog.snapshot().droppedLines, 0)
})

test('losing the terminal does not lose the file record or throw into game processing', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-log-output-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'bot.log')
  const { log, liveLog } = createBotLog({ file, output: () => { throw new Error('terminal closed') } })
  assert.doesNotThrow(() => log.error('保存結果を確認できません', { category: 'system' }))
  await liveLog.close()
  assert.match(await fs.readFile(file, 'utf8'), /\[ERROR\] \[システム\] 保存結果を確認できません/)
})
