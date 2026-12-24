'use strict'
// From dusk the expedition goes home and into its bed (src/modes/dragon-night.js).
// Live 2026-11-18 22:03-22:07 JST: hunting beside the house after dark, health 19.1 -> 3.6 in nine hits.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { nightHome, TRY_MS } = require('../src/modes/dragon-night')
const { bedOf } = require('../src/modes/house/house-spawn')
const { NIGHT } = require('../src/modes/dragon-rest-pit')
const { homeward } = require('../src/travel/night-stop')

const origin = { x: 0, y: 64, z: 0 }
function scene ({ time = 13000, source = 'server_set_time', home = true, bedReady = true, skips = true, refuse = null, rest = null } = {}) {
  let clock = 1000000
  const bed = bedOf(origin)
  const f = { used: 0, woken: 0, logs: [], time, source, approached: 0, homeward: [] }
  f.ctx = {
    shared: { playerHouse: { origin, done: true } }, now: () => clock, log: line => f.logs.push(line), cancelled: () => false,
    getBlock: (x, y, z) => x === bed.x && y === bed.y && z === bed.z ? { known: true, name: 'minecraft:bed' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' },
    hands: { walk: async () => true },
    operations: { interactions: {
      previewUseBed: () => ({ ready: bedReady }),
      useBed: async () => { if (refuse) throw new Error(refuse); f.used++; if (skips) f.time = 24000 + 10 },
      wakeBed: async () => { f.woken++ } } }
  }
  f.step = () => nightHome(f.ctx, { clock: () => ({ time: f.time, source: f.source }), rest, approach: async () => { f.approached++; f.homeward.push(homeward(f.ctx.shared, clock)); return home }, sleep: async ms => { clock += ms } })
  f.tick = ms => { clock += ms }
  return f
}

test('by day, with an unknown clock or without a finished house, the step is not a night step', async () => {
  assert.equal(await scene({ time: 6000 }).step(), null)
  assert.equal(await scene({ source: 'guess' }).step(), null, 'an unknown clock is not a night')
  const f = scene(); f.ctx.shared.playerHouse.done = false
  assert.equal(await f.step(), null)
})

test('after dusk away from home: the step walks home and does nothing else', async () => {
  const f = scene({ home: false })
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.equal(f.used, 0)
})

test('at home the bed is used; the night is slept when the received clock says morning', async () => {
  const f = scene()
  const out = await f.step()
  assert.equal(f.used, 1)
  assert.equal(f.woken, 0, 'the server woke the sleeper')
  assert.equal(out.reason, '朝になりました。作業に戻ります。')
  assert.equal(await f.step(), null, 'morning: the ordinary steps go on')
})

test('the night does not pass: out of the bed, wait in the house, try again after the rest', async () => {
  const f = scene({ skips: false })
  assert.equal((await f.step()).reason, '夜のため、本拠点の中で朝を待ちます。')
  assert.equal(f.used, 1); assert.equal(f.woken, 1)
  f.tick(2000)
  await f.step()
  assert.equal(f.used, 1, 'not again within the rest')
  f.tick(TRY_MS)
  await f.step()
  assert.equal(f.used, 2)
})

test('a refused bed (monsters near) is logged and the Bot stays in the house', async () => {
  const f = scene({ refuse: 'monsters nearby' })
  assert.equal((await f.step()).reason, '夜のため、本拠点の中で朝を待ちます。')
  assert.equal(f.logs.filter(line => /本拠点のベッドを使えません（monsters nearby）/.test(line)).length, 1)
})

// Live 2026-12-24 17:15:03-17:21:31 JST, the first night with the starter's bed (229, 118, 130): 「夜のため、本拠点へ
// 戻ります。」, then the trip home dug its own night pit 35 m from the bed and the night passed in it, unslept.
// Before (main 0cfdf8f): the approach ran with no mark, and the long trip stopped for its night pit.
const lid = () => {
  const calls = []
  return { calls, sleeping: () => false, under: () => true, enterNight: async () => { calls.push('enterNight'); return { phase: 'waiting', reason: NIGHT, wait: { code: 'DAWN' }, way: 'pit' } } }
}

test('35 m from the bed after dusk the walk home goes on, marked so that its trip digs no night pit on the way', async () => {
  const rest = lid(), f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 35.5, y: 64, z: bed.z + 0.5 })
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.equal(f.approached, 1)
  assert.deepEqual(f.homeward, [true], 'marked while the trip home runs')
  assert.equal(f.ctx.shared.travelNightHome, undefined, 'and not after it')
  assert.deepEqual(rest.calls, [])
})

test('farther than 64 m from the bed after dusk the night is spent under a lid where the Bot stands, with no walk home', async () => {
  const rest = lid(), f = scene({ rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 80.5, y: 64, z: bed.z + 0.5 })
  const out = await f.step()
  assert.equal(out.reason, NIGHT)
  assert.equal(out.way, 'under')
  assert.deepEqual(rest.calls, ['enterNight'])
  assert.equal(f.approached, 0)
  assert.equal(f.used, 0)
})

test("already under the long trip's lid the night is waited out in it; out of its column the walk home goes on", async () => {
  const rest = lid(), f = scene({ rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 35.5, y: 61, z: bed.z + 0.5 })
  f.ctx.shared.travelNight = { cover: { x: bed.x + 35, y: 63, z: bed.z }, reason: 'night', pitTried: 0 }
  const out = await f.step()
  assert.deepEqual(out, { phase: 'waiting', reason: NIGHT, wait: { code: 'DAWN' }, way: 'under' })
  assert.equal(f.approached, 0)
  rest.under = () => false
  await f.step()
  assert.equal(f.approached, 1)
})

test("the walk home has two minutes a night; then, outside the house, the night goes under a lid where the Bot stands", async () => {
  const rest = lid(), f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 20.5, y: 64, z: bed.z + 0.5 })
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  f.tick(119000)
  await f.step()
  assert.deepEqual(f.homeward, [true, true])
  assert.deepEqual(rest.calls, [])
  f.tick(1000)
  assert.equal((await f.step()).way, 'under')
  assert.deepEqual(rest.calls, ['enterNight'])
  assert.equal(f.approached, 2)
})

test('late, with no pit to be dug where it stands, the walk home goes on unmarked: its trip may stop for a pit of its own', async () => {
  const rest = { ...lid(), enterNight: async () => null }, f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 20.5, y: 64, z: bed.z + 0.5 })
  await f.step()
  f.tick(120000)
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.deepEqual(f.homeward, [true, false])
})

test("in the house the bed stays the night's place after the walk's two minutes", async () => {
  const rest = lid(), f = scene({ rest, skips: false }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 0.5, y: bed.y, z: bed.z + 0.5 })
  await f.step()
  f.tick(TRY_MS + 120000)
  await f.step()
  assert.deepEqual(rest.calls, [])
  assert.equal(f.used, 2)
})

test('each night has its own two minutes: the record goes by day, and one of an earlier night is not this one', async () => {
  const rest = lid(), f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 20.5, y: 64, z: bed.z + 0.5 })
  await f.step()
  f.tick(120000)
  assert.equal((await f.step()).way, 'under')
  f.time = 24000 + 100
  assert.equal(await f.step(), null)
  assert.equal(f.ctx.shared.dragonNight.homeWalk, undefined)
  f.time = 24000 + 13000
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.deepEqual(rest.calls, ['enterNight'], 'the next night walks home again')
  // No look by day (in the mine all day): a record 20 minutes old, or one from later in a night, is an earlier night's.
  f.ctx.shared.dragonNight.homeWalk = { at: f.ctx.now() - 20 * 60000, dayTime: 12000 }
  await f.step()
  f.ctx.shared.dragonNight.homeWalk = { at: f.ctx.now() - 5 * 60000, dayTime: 20000 }
  await f.step()
  assert.deepEqual(rest.calls, ['enterNight'])
  assert.equal(f.approached, 4)
})

