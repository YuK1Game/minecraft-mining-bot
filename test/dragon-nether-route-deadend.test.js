'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { survey } = require('../src/modes/dragon-nether-route')
const { predictedFortresses } = require('../src/modes/nether/fortress-seed')

// A three-cell basalt ledge walled in by blackstone (no netherrack to tunnel): the shape the Bot stood still on in
// the nether (live 2026-12-07 01:39-01:47 JST).
function ledge ({ seed = null } = {}) {
  const open = new Set(), floorAt = new Set()
  for (let x = 10; x <= 12; x++) { floorAt.add(`${x},63,0`); open.add(`${x},64,0`); open.add(`${x},65,0`) }
  const getBlock = (x, y, z) => {
    const k = `${x},${y},${z}`
    if (open.has(k)) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    if (floorAt.has(k)) return { known: true, name: 'minecraft:basalt', boundingBox: 'block' }
    return { known: true, name: 'minecraft:blackstone', boundingBox: 'block' }
  }
  let feet = { x: 12.5, y: 64, z: 0.5 }
  const walks = []
  const ctx = {
    getBlock,
    getFeet: () => feet,
    where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }),
    runtime: { host: () => ({ world: { revision: () => null }, meta: { startGame: { seed } } }) },
    hands: { walk: async p => { walks.push(p); return true }, pick: async () => true, mine: async () => true, canMine: () => true },
    move: p => { feet = p }
  }
  return { ctx, walks }
}

test('a dead-end ledge walks back along the recorded route on the third pass instead of standing still', async () => {
  const { ctx, walks } = ledge()
  const nether = { gate: { x: 0, y: 64, z: 0 }, route: [{ x: 0, y: 64, z: 0 }, { x: 5, y: 64, z: 0 }, { x: 10, y: 64, z: 0 }] }
  for (let i = 0; i < 2; i++) assert.equal((await survey(ctx, nether)).reason, '崖と溶岩を避けて別の通路を探します')
  assert.equal(walks.length, 0)
  const third = await survey(ctx, nether)
  assert.equal(third.reason, '行き止まりのため、記録した退路を戻って別の道を探します')
  assert.equal(walks.length, 1)
  assert.equal(walks[0].x, 0.5)
  assert.ok(Object.values(nether.visits).some(v => v >= 4))
  assert.equal(nether.dead, undefined)
})

test('with no bricks seen, the search heads for the seed-predicted fortress and drops a guess once reached', async () => {
  const seed = '2554692787878617770'
  const first = predictedFortresses(seed, { x: 2037, z: 1452 })[0]
  assert.deepEqual(first, { x: 1960, z: 2104 })
  const { ctx } = ledge({ seed })
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, route: [] }
  ctx.move({ x: 2037.5, y: 64, z: 1452.5 })
  await survey(ctx, nether)
  assert.equal(nether.fortressGuess.x, 1960)
  assert.equal(nether.fortressGuess.z, 2104)
  ctx.move({ x: 1960.5, y: 64, z: 2100.5 })
  // The guess is judged once the tunnel under it has climbed out (nether/fortress-tunnel.js).
  if (nether.fortressTunnel) nether.fortressTunnel.done = true
  await survey(ctx, nether)
  assert.deepEqual(nether.fortressGuessesTried, [{ x: 1960, z: 2104 }])
  assert.notEqual(nether.fortressGuess?.x === 1960 && nether.fortressGuess?.z === 2104, true)
})

// Live 2026-12-09 03:03-03:20 JST: walled at the gate with its raises spent, the tunnel began again at Y103 each time.
test('back by the gate, a walled tunnel starts afresh with its level and raises unused', async () => {
  const { ctx } = ledge()
  const nether = { gate: { x: 12, y: 64, z: 0 }, route: [], fortressGuess: { x: 600, y: 64, z: 0 }, fortressTunnel: { v: 3, goal: { x: 600, z: 0 }, refused: ['1,1,1'], dug: [], stuck: 0, done: true, walled: { x: 12, y: 64, z: 0 }, level: 103, raises: 3, raisedAt: { x: 12, y: 64, z: 0 }, backtracks: 5, lastAt: { x: 12, y: 64, z: 0 } } }
  await survey(ctx, nether)
  const plan = nether.fortressTunnel
  assert.notEqual(plan.level, 103)
  assert.ok((plan.raises ?? 0) <= 1, JSON.stringify(plan))
  assert.equal(plan.backtracks ?? 0, 0)
})
