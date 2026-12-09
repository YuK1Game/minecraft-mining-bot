'use strict'

// Ender pearls from the nether's warped forest (src/modes/nether/warped-forest.js): the forest is recorded from the
// biomes of the received chunk columns, the hunt goes there while `nether.pearlGoal` is set, and every wait ends.
const test = require('node:test')
const assert = require('node:assert/strict')
const { noteWarped, huntOpen, stepPearlHunt, HUNT_MS, REST_MS } = require('../src/modes/nether/warped-forest')
const { PLAN_V } = require('../src/modes/nether/fortress-tunnel')
const { stepNether } = require('../src/modes/dragon-nether')

const gate = { x: 1932, y: 73, z: 1456 }
const air = { known: true, boundingBox: 'empty', name: 'minecraft:air', extra: [] }
const portal = { known: true, boundingBox: 'empty', name: 'minecraft:portal', extra: [] }
const rock = { known: true, boundingBox: 'block', name: 'minecraft:netherrack', extra: [] }
function fixture ({ feet = { x: 2100.5, y: 60, z: 1500.5 }, cargo = {}, columns = [], actors = [], health = 20, dimension = 'nether' } = {}) {
  const items = Object.entries({ cooked_beef: 20, cobblestone: 64, ...cargo }).map(([name, count], slot) => ({ name: 'minecraft:' + name, count, slot }))
  const lines = [], strikes = [], looks = []
  const input = { stats: () => ({ target: null, running: true }), lookAt: p => looks.push(p), start () {}, stop () {} }
  const ctx = { memory: { nether: { gate, homeGate: { x: 15462, y: 72, z: 11654 }, sheltered: true, roundTrip: true }, lastLife: { connectionId: 'a', deathId: 0 } }, shared: {},
    cancelled: () => false, getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }), log: line => lines.push(line),
    getBlock: (x, y, z) => x === 15462 && z === 11654 && [72, 73].includes(y) ? portal : y < Math.floor(feet.y) ? rock : air,
    runtime: { raw: () => ({ dimension, health, connectionId: 'a' }), inventory: () => ({ known: true, items }),
      armor: () => ({ known: true, worn: [{ name: 'minecraft:golden_boots' }] }),
      host: () => ({ world: { biomeColumns: id => id === 180 ? columns : [] }, entities: { snapshot: () => actors, nearby: () => actors } }),
      expeditionStrike: async (mob, weapon) => { strikes.push([mob.runtimeId, weapon]); return { hitsRequested: 1 } }, dragonItems: { input: () => input } },
    supplies: { countPotion: () => 0, prepare: async () => ({ done: true }), remainingEffect: () => 0 }, hands: { walk: async () => true } }
  return { ctx, n: ctx.memory.nether, items, lines, strikes, looks }
}

test('the warped forest nearest the gate is recorded from the received columns, once', () => {
  const { ctx, n, lines } = fixture({ columns: [{ x: 140, z: 95 }, { x: 131, z: 92 }] })
  assert.equal(huntOpen(n), false)
  noteWarped(ctx, n, 100000)
  assert.deepEqual({ x: n.warped.x, z: n.warped.z }, { x: 131 * 16 + 8, z: 92 * 16 + 8 })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /歪んだ森を受信しました/)
  noteWarped(ctx, n, 200000)
  assert.equal(lines.length, 1, 'the same forest is not said again')
  assert.equal(huntOpen(n), true)
  assert.equal(huntOpen({ ...n, pearlHuntSpent: 1000 }, 1000 + REST_MS - 1), false)
  assert.equal(huntOpen({ ...n, pearlHuntSpent: 1000 }, 1000 + REST_MS + 1), true)
})

test('at the forest an enderman is drawn by the look and struck when it is close; the pearls end the hunt', async () => {
  const mob = { runtimeId: '7', entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x: 2110.5, y: 60, z: 1500.5 } }
  const { ctx, n, items, strikes, looks } = fixture({ actors: [mob] })
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  const step = () => stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  await step()
  assert.ok(n.pearlHunt.arrived, 'the tunnel has done its part: the hunt begins here')
  assert.equal(looks.length, 1, 'ten metres off: the look draws it')
  mob.position = { x: 2102.5, y: 60, z: 1500.5 }
  await step()
  assert.deepEqual(strikes, [['7', 'melee']])
  items.push({ name: 'minecraft:ender_pearl', count: 14, slot: 9 })
  await step()
  assert.equal(n.returning, 'pearls')
})

test('forty-five minutes at the forest with no pearl ends the hunt for three hours', async () => {
  const { ctx, n, lines } = fixture()
  n.warped = { x: 2104, z: 1480, d: 174 }
  n.fortressTunnel = { v: PLAN_V, goal: { x: 2104, z: 1480 }, done: true, dug: [], refused: [], lastAt: { x: 2100, y: 60, z: 1500 } }
  let clock = 1000
  await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  assert.equal(n.returning ?? null, null)
  clock += HUNT_MS + 1000
  await stepPearlHunt(ctx, n, { target: 14, now: () => clock })
  assert.equal(n.returning, 'pearls_none')
  assert.equal(huntOpen(n, clock), false)
  assert.match(lines.join('\n'), /45 分パールが増えません/)
})

test('low health or food turns the hunt back, and no recorded forest ends it', async () => {
  const hurt = fixture({ health: 10 })
  hurt.n.warped = { x: 2104, z: 1480, d: 174 }
  await stepPearlHunt(hurt.ctx, hurt.n, { target: 14 })
  assert.equal(hurt.n.returning, 'supplies')
  const none = fixture()
  await stepPearlHunt(none.ctx, none.n, { target: 14 })
  assert.equal(none.n.returning, 'pearls_none')
})

test('on the overworld the pearl goal ends the nether stage with the pearls, or when the hunt gave up', async () => {
  const got = fixture({ dimension: 'overworld', cargo: { ender_pearl: 14 }, feet: { x: 15462.5, y: 72, z: 11656.5 } })
  Object.assign(got.n, { pearlGoal: 14, warped: { x: 2104, z: 1480, d: 174 } })
  const out = await stepNether(got.ctx)
  assert.equal(out.done, true)
  assert.equal(got.n.pearlGoal, undefined)
  const spent = fixture({ dimension: 'overworld', feet: { x: 15462.5, y: 72, z: 11656.5 } })
  Object.assign(spent.n, { pearlGoal: 14, warped: { x: 2104, z: 1480, d: 174 }, pearlHuntSpent: Date.now() })
  const back = await stepNether(spent.ctx)
  assert.equal(back.done, true)
  assert.match(back.reason, /洞窟/)
})

test('what the biome reader took in is said once an hour, with the biomes it knows by name', () => {
  // The reader was written without a captured packet; the swamp round the pond by the house is its check in the overworld.
  const { biomeReport, REPORT_MS } = require('../src/modes/nether/warped-forest')
  const lines = []
  const counts = { 6: 40, 7: 3, 180: 0 }
  let stats = { biomeColumns: 4, biomeErrors: 0 }
  const ctx = { shared: {}, log: line => lines.push(line), runtime: { host: () => ({ world: { stats: () => stats, biomeColumns: id => new Array(counts[id] ?? 0).fill({ x: 0, z: 0 }) } }) } }
  assert.equal(biomeReport(ctx, 1000), null, 'too few columns yet')
  stats = { biomeColumns: 289, biomeErrors: 2 }
  assert.match(biomeReport(ctx, 2000), /289 列読みました（読めなかった列 2・そのバイオームがある列の数は 沼地 40、川 3）/)
  assert.equal(biomeReport(ctx, 2000 + REPORT_MS - 1), null)
  assert.equal(lines.length, 1)
  stats = { biomeColumns: 0, biomeErrors: 300 }; counts[6] = 0; counts[7] = 0
  assert.match(biomeReport(ctx, 2000 + REPORT_MS), /0 列読みました（読めなかった列 300・そのバイオームがある列の数は 名前を知っているものなし）/)
  // Each dimension has its own hour: through the gate the nether's columns are said at once.
  let dim = 'overworld'
  const two = { shared: { biomeReportAt: 5 }, log () {}, runtime: { raw: () => ({ dimension: dim }), host: () => ({ world: { stats: () => ({ biomeColumns: 200, biomeErrors: 0 }), biomeColumns: id => id === 180 && dim === 'nether' ? [{ x: 1, z: 1 }] : [] } }) } }
  assert.match(biomeReport(two, 1000), /200 列/)
  assert.equal(biomeReport(two, 2000), null)
  dim = 'nether'
  assert.match(biomeReport(two, 3000), /歪んだ森 1/)
  assert.equal(biomeReport(two, 4000), null)
  // A world without the reader's counts (an older host still running) says nothing.
  assert.equal(biomeReport({ shared: {}, runtime: { host: () => ({ world: { stats: () => ({}) } }) } }, 1), null)
  assert.equal(biomeReport({ shared: {}, runtime: { host: () => { throw new Error('no host') } } }, 1), null)
})
