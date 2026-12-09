'use strict'

// What the Bot gave up on is kept over a restart of the process (src/modes/goal/durable-memory.js). Live 2026-12-08
// 23:52 JST: after a rejoin the Bot made its sixth trip to an old mine it could not reach, because the give-up was in
// `shared` only.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDurableMemory, SAVE_MS, KEEP_MS } = require('../src/modes/goal/durable-memory')

function disk () {
  const files = new Map()
  return { files, write: async (file, value) => { files.set(file, JSON.stringify(value)) }, read: file => { if (!files.has(file)) throw new Error('ENOENT'); return files.get(file) } }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

test('the rests of one process are read back by the next, in the same world only', async () => {
  const d = disk()
  let clock = 1000000
  const first = { dragonStoredTried: { '1,2,3:log': { at: clock, held: 0, looks: 4 } }, mineFetchFailed: new Map([['old:upper', { at: clock, times: 3 }]]), playerDropSkips: { 77: 1 } }
  const a = createDurableMemory({ root: '/r', shared: first, scope: () => 'world-a', now: () => clock, ...d })
  a.tick()
  assert.equal(d.files.size, 0, 'the first look only reads')
  first.dragonCellRest = { '5,6,7': { until: clock + 600000, times: 2 } }
  clock += SAVE_MS + 1
  a.tick()
  await settle()
  assert.equal(d.files.size, 1)

  const lines = [], made = {}, next = { dragonCellRest: made }
  const b = createDurableMemory({ root: '/r', shared: next, scope: () => 'world-a', now: () => clock + 60000, log: line => lines.push(line), ...d })
  b.tick()
  assert.deepEqual(next.dragonStoredTried, first.dragonStoredTried)
  assert.deepEqual(next.dragonCellRest, first.dragonCellRest)
  assert.equal(next.dragonCellRest, made, 'a slot made empty before the world was known is filled in place')
  assert.ok(next.mineFetchFailed instanceof Map)
  assert.deepEqual(next.mineFetchFailed.get('old:upper'), { at: 1000000, times: 3 })
  assert.equal(next.playerDropSkips, undefined, 'entity ids mean nothing after a restart')
  assert.match(lines[0], /引き継ぎました/)

  const other = {}
  createDurableMemory({ root: '/r', shared: other, scope: () => 'world-b', now: () => clock, ...d }).tick()
  assert.deepEqual(other, {})
})

test('an old file is not read, a filled slot is not replaced, and nothing is written while nothing changed', async () => {
  const d = disk()
  let clock = 5000000
  const shared = { gatherSpent: { log: { have: 0, since: clock } } }
  const a = createDurableMemory({ root: '/r', shared, scope: () => 'w', now: () => clock, ...d })
  a.tick()
  shared.gatherSpent.log.have = 2
  clock += SAVE_MS + 1; a.tick(); await settle()
  const saved = [...d.files.values()][0]
  clock += SAVE_MS + 1; a.tick(); await settle()
  assert.equal([...d.files.values()][0], saved, 'unchanged: not written again')

  const late = {}
  createDurableMemory({ root: '/r', shared: late, scope: () => 'w', now: () => clock + KEEP_MS + 1, ...d }).tick()
  assert.deepEqual(late, {}, 'rests older than the longest rest are gone')

  const own = { gatherSpent: { planks: { have: 1 } } }
  createDurableMemory({ root: '/r', shared: own, scope: () => 'w', now: () => clock, ...d }).tick()
  assert.deepEqual(own.gatherSpent, { planks: { have: 1 } })
})

test('no world yet, a broken file and a failing write stop nothing', async () => {
  const shared = {}
  let key = null, clock = 1
  const m = createDurableMemory({ root: '/r', shared, scope: () => key, now: () => clock, read: () => '{broken', write: async () => { throw new Error('disk full') } })
  m.tick()
  key = 'w'
  m.tick()
  shared.netherTopUp = { arrow: { last: 1, since: 1 } }
  clock += SAVE_MS + 1; m.tick(); await settle()
  clock += SAVE_MS + 1; m.tick(); await settle()
  assert.deepEqual(Object.keys(shared), ['netherTopUp'])
})
