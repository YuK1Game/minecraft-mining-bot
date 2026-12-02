'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const { panel } = require('./helpers/dashboard-log-panel')
const { CATEGORIES, LEVELS } = require('../src/common/log-format')

test('log view reads new and old timestamps and keeps the full date in hover and search', () => {
  const p = panel()
  const rows = p.push('[2026-12-02 22:14:47.301 JST] [INFO] [システム] 行動コードを反映しました。', '[07:14:47.301 JST] 行動コードを反映しました。', '07:15:00 JST 露天掘りを開始', 'no timestamp here')
  assert.deepEqual(rows.map(r => [r.time, r.shown]), [['22:14:47.301', '行動コードを反映しました。'], ['07:14:47.301', '行動コードを反映しました。'], ['07:15:00', '露天掘りを開始'], ['', 'no timestamp here']])
  assert.match(rows[0].title, /^\[2026-12-02 22:14:47\.301 JST\]/)
  p.ids['log-search'].value = '2026-12-02'; p.ids['log-search'].emit('input')
  assert.deepEqual(p.rows().map(r => r.hidden), [false, true, true, true])
})

test('severity and activity use shared labels and filter independently without inspecting message keywords', () => {
  const p = panel()
  let rows = p.push('[2026-12-02 22:15:00.000 JST] [INFO] [採掘] 前回の失敗地点を避けて別の候補へ進みます。', '[2026-12-02 22:15:01.000 JST] [WARN] [採掘] 採掘の進捗が止まっています。', '[2026-12-02 22:15:02.000 JST] [ERROR] [戦闘] 入力の送信を完了できませんでした。')
  assert.deepEqual(rows.map(r => [r.level, r.kind]), [['INFO', '採掘'], ['WARN', '採掘'], ['ERROR', '戦闘']])
  assert.deepEqual(p.ids['log-category'].children.map(option => [option.value, option.textContent]), Object.entries(CATEGORIES))
  assert.deepEqual(p.ids['log-level'].children.map(option => option.value), LEVELS)
  p.ids['log-category'].value = 'mining'; p.ids['log-category'].emit('change')
  assert.deepEqual(p.rows().map(r => r.hidden), [false, false, true])
  p.ids['log-level'].value = 'WARN'; p.ids['log-level'].emit('change')
  assert.deepEqual(p.rows().map(r => r.hidden), [true, false, true])
  assert.match(p.ids['log-count'].textContent, /表示 1 行 \/ 保持 3 行/)
  p.ids['log-category'].value = 'combat'; p.ids['log-level'].value = 'ERROR'; p.view.refresh()
  rows = p.rows()
  assert.deepEqual(rows.map(r => r.hidden), [true, true, false])
  assert.match(rows[2].cls, /level-error category-combat/)
})

test('bound combat diagnostic metrics collapse only within one severity, category and calendar date', () => {
  const p = panel()
  const approach = (time, distance, level = 'DEBUG', category = '戦闘', date = '2026-12-02') => `[${date} ${time} JST] [${level}] [${category}] 戦闘接近: target=drowned distance=${distance}m context={"claimId":35,"runtimeId":"100"}`
  let rows = p.push(approach('22:31:38.367', '4.0'), approach('22:31:38.430', '3.9'), approach('22:31:38.482', '3.7'))
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].time, rows[0].shown, rows[0].repeat], ['22:31:38.482', '戦闘接近: target=drowned distance=3.7m', '×3'])
  rows = p.push(approach('22:31:39.000', '3.5', 'INFO'), approach('22:31:40.000', '3.4', 'DEBUG', '移動'), approach('00:00:00.000', '3.3', 'DEBUG', '戦闘', '2026-12-03'))
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map(r => r.repeat), ['×3', null, null, null])
  assert.match(p.ids['log-count'].textContent, /表示 4 行/)
})

test('distinct operations and actors retain their records and remain searchable, including nested context IDs', () => {
  for (const [level, body] of [['INFO', '戦闘開始: target=zombie mode=melee'], ['DEBUG', '戦闘接近: target=zombie distance=3.0m']]) {
    const p = panel()
    const line = context => `[2026-12-02 22:31:38.359 JST] [${level}] [戦闘] ${body} context=${JSON.stringify(context)}`
    const first = { claimId: 35, runtimeId: '100', scope: { connectionId: 'session-one' } }
    const second = { claimId: 36, runtimeId: '200', scope: { connectionId: 'session-one' } }
    const third = { ...second, scope: { connectionId: 'session-two' } }
    const rows = p.push(line(first), line(second), line(third))
    assert.equal(rows.length, 3, level)
    assert.ok(rows.every(row => row.repeat === null))
    p.ids['log-search'].value = '"runtimeId":"100"'; p.view.refresh()
    assert.deepEqual(p.rows().map(row => row.hidden), [false, true, true])
    p.ids['log-search'].value = 'session-two'; p.view.refresh()
    assert.deepEqual(p.rows().map(row => row.hidden), [true, true, false])
  }
})

test('ordinary work and generic diagnostics keep distinct numeric evidence; exact repetitions still group', () => {
  const p = panel()
  const line = (body, level = 'INFO') => `[2026-12-02 22:31:38.359 JST] [${level}] [収納] ${body} context={"operationId":"store-1"}`
  let rows = p.push(line('チェスト (1, 64, 2) へ10個預けました'), line('チェスト (2, 64, 2) へ10個預けました'), line('チェスト (2, 64, 2) へ12個預けました'))
  assert.equal(rows.length, 3)
  assert.ok(rows.every(row => row.repeat === null))
  rows = p.push(line('受信した枠: 1', 'DEBUG'), line('受信した枠: 2', 'DEBUG'), line('受信した枠: 2', 'DEBUG'))
  assert.equal(rows.length, 5)
  assert.equal(rows.at(-1).repeat, '×2')
  rows = p.push(line('収納の照合を始めます'), line('収納の照合を始めます'))
  assert.equal(rows.length, 6)
  assert.equal(rows.at(-1).repeat, '×2')
})

test('combat metric grouping requires a bound identity and never normalizes body IDs or result codes', () => {
  const p = panel()
  const line = (body, context = null) => `[2026-12-02 22:31:38.359 JST] [DEBUG] [戦闘] ${body}${context == null ? '' : ' context=' + context}`
  const rows = p.push(
    line('戦闘接近: target=100 distance=3.0m', '{"claimId":35}'),
    line('戦闘接近: target=200 distance=3.0m', '{"claimId":35}'),
    line('戦闘スライス: distance=3.0m code=ERROR_1 hits=1 shots=0/0', '{"claimId":35}'),
    line('戦闘スライス: distance=2.9m code=ERROR_2 hits=2 shots=0/0', '{"claimId":35}'),
    line('戦闘接近: target=zombie distance=3.0m'),
    line('戦闘接近: target=zombie distance=2.9m'),
    line('戦闘接近: target=zombie distance=2.8m', '{"phase":"approach"}'),
    line('戦闘接近: target=zombie distance=2.7m', '{"phase":"approach"}')
  )
  assert.equal(rows.length, 8)
  assert.ok(rows.every(row => row.repeat === null))
})

test('warnings and errors stay separate even when their message shape and timestamp match', () => {
  const p = panel()
  const warning = '[2026-12-02 22:31:38.000 JST] [WARN] [安全] 退避を確認できません。'
  const error = '[2026-12-02 22:31:39.000 JST] [ERROR] [接続] 接続を継続できません。'
  const rows = p.push(warning, warning, error, error)
  assert.equal(rows.length, 4)
  assert.ok(rows.every(row => row.repeat === null))
})

test('context stays available in hover and search while the message is safely rendered as text', () => {
  const p = panel()
  const message = '戦闘開始: target=<img src=x onerror=alert(1)>'
  const rows = p.push(`[2026-12-02 22:31:38.359 JST] [INFO] [戦闘] ${message} context={"claimId":35,"scope":{"connectionId":"aeb31da1"}}`)
  assert.equal(rows[0].shown, message)
  assert.match(rows[0].title, /context=\{"claimId":35/)
  assert.equal(rows[0].kind, '戦闘')
  assert.ok(!p.createdTags.includes('img'))
  p.ids['log-search'].value = 'aeb31da1'; p.view.refresh()
  assert.equal(p.rows()[0].hidden, false)
  p.ids['log-search'].value = 'not in any line'; p.view.refresh()
  assert.equal(p.rows()[0].hidden, true)
})

test('SSE still accepts JSON strings and the view releases its connection and listeners', () => {
  let source
  class Events {
    constructor (url) { this.url = url; this.closed = false; source = this }
    close () { this.closed = true }
  }
  const p = panel({ EventSource: Events })
  assert.equal(source.url, '/api/logs/stream')
  source.onopen(); assert.equal(p.ids['log-status'].textContent, '受信中')
  source.onmessage({ data: JSON.stringify('[2026-12-02 22:31:38.359 JST] [INFO] [収納] 収納を完了しました。') })
  source.onmessage({ data: JSON.stringify({ message: 'unexpected wire format' }) })
  source.onmessage({ data: '{bad json' })
  p.view.flush()
  assert.deepEqual(p.rows().map(r => r.kind), ['収納'])
  source.onerror(); assert.equal(p.ids['log-status'].textContent, '再接続中…')
  p.view.destroy()
  assert.equal(source.closed, true)
  assert.equal(p.timers.size, 0)
  p.push('after destroy')
  assert.equal(p.rows().length, 1)
})

test('the view retains the latest 1500 rows during a burst', () => {
  const p = panel()
  const rows = p.push(...Array.from({ length: 1502 }, (_, i) => `[2026-12-02 22:31:38.359 JST] [ERROR] [システム] incident ${i}`))
  assert.equal(rows.length, 1500)
  assert.equal(rows[0].shown, 'incident 2')
  assert.equal(rows.at(-1).shown, 'incident 1501')
  assert.match(p.ids['log-count'].textContent, /保持 1,500 行/)
})

test('the browser loads the real shared modules before the extracted log view', () => {
  const root = path.resolve(__dirname, '..')
  const html = fs.readFileSync(path.join(root, 'dashboard/index.html'), 'utf8')
  const scripts = [...html.matchAll(/<script src="([^"]+)" defer><\/script>/g)].map(match => match[1])
  const assets = ['/log-labels.js', '/log-format.js', '/logs.js']
  assert.deepEqual(scripts.filter(value => assets.includes(value)), assets)
  const context = vm.createContext({ setTimeout, clearTimeout })
  for (const file of ['src/common/log-labels.js', 'src/common/log-format.js', 'dashboard/logs.js']) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file })
  assert.equal(typeof context.BotLogView.createLogPanel, 'function')
  const p = panel()
  const browserView = context.BotLogView.createLogPanel({ document: p.document, setTimer: () => 1, clearTimer: () => {} })
  browserView.push('[2026-12-02 22:31:38.359 JST] [INFO] [建築] 壁を設置しました。'); browserView.flush()
  assert.equal(p.rows()[0].kind, '建築')
  browserView.destroy(); p.view.destroy()
})
