'use strict'
// Hurt in the Nether near the gate, the walk back asks the fight to give way (dragon-nether-route.js
// `returnAlongRoute` → combat-coordinator.js `yieldToGate`). Live 2026-12-07 18:34:57-18:35:42 JST: by the gate's
// magma cubes 「記録済みの退路をゲートまで戻ります」 waited for each fight and the Bot died 20 m from the portal.
const test = require('node:test')
const assert = require('node:assert/strict')
const { returnAlongRoute, gateYields, GATE_YIELD_M } = require('../src/modes/dragon-nether-route')

function ctx (health, feet) {
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  return { shared: {}, getFeet: () => feet, where: () => feet, getBlock: () => air, hands: { walk: async () => false }, cancelled: () => false,
    runtime: { raw: () => ({ health, dimension: 'nether' }), host: () => ({ world: { revision: () => 1 } }) } }
}

// One received floor at y 74 so that a walk has somewhere to go; `walks`: what the hands answer.
function ctxOn (health, feet, walks) {
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const rack = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  return { shared: {}, getFeet: () => feet, where: () => feet, getBlock: (x, y, z) => y <= Math.floor(feet.y) - 1 ? rack : air, hands: { walk: async () => walks, why: () => 'No safe route found' }, cancelled: () => false, log: () => {},
    runtime: { raw: () => ({ health, dimension: 'nether' }), host: () => ({ world: { revision: () => 1 } }) } }
}

test('hurt on the way back, the fight gives way for a few seconds while the walk goes, near the gate or 75 m out; healthy, it does not', async () => {
  const nether = { gate: { x: 1966, y: 75, z: 1440 }, route: [] }
  const hurt = ctxOn(10.2, { x: 1967.5, y: 75, z: 1455.5 }, true)
  await returnAlongRoute(hurt, nether).catch(() => null)
  assert.ok(hurt.shared.gateRetreat?.until > Date.now())
  const well = ctxOn(18, { x: 1967.5, y: 75, z: 1455.5 }, true)
  await returnAlongRoute(well, nether).catch(() => null)
  assert.equal(well.shared.gateRetreat, undefined)
  const far = ctxOn(8, { x: 2013.5, y: 90, z: 1495.5 }, true)
  await returnAlongRoute(far, nether).catch(() => null)
  assert.ok(far.shared.gateRetreat?.until > Date.now(), '75 m out too (2026-12-07 19:02 JST)')
})

// Live 2026-12-10 05:49:22-05:49:25 JST at the blazes' spawner (1994, 67, 2115), gate (1932, 73, 1456): the heal asked
// for the gate, the walk was refused, and a blaze at 1.1 m struck four times with no swing in answer.
test('650 m from the gate the fight keeps its turn, and near the gate a refused walk gives the yield back', async () => {
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, route: [] }
  assert.equal(gateYields({ x: 1994, y: 67, z: 2115 }, nether.gate), false)
  assert.equal(gateYields({ x: 1940, y: 74, z: 1470 }, nether.gate), true)
  assert.ok(GATE_YIELD_M >= 75 && GATE_YIELD_M < 600)
  const spawner = ctxOn(11.3, { x: 1994.5, y: 67, z: 2115.5 }, false)
  await returnAlongRoute(spawner, nether).catch(() => null)
  assert.equal(spawner.shared.gateRetreat, undefined)
  const refused = ctxOn(8, { x: 1940.5, y: 74, z: 1470.5 }, false)
  await returnAlongRoute(refused, nether).catch(() => null)
  assert.equal(refused.shared.gateRetreat, undefined, 'the walk did not go: the enemy beside the Bot is the fight\'s')
  const going = ctxOn(8, { x: 1940.5, y: 74, z: 1470.5 }, true)
  await returnAlongRoute(going, nether).catch(() => null)
  assert.ok(going.shared.gateRetreat?.until > Date.now())
})

// Live 2026-12-08 09:52:53-09:53:17 JST: burning 8 m from the portal with no crumb to join, the Bot stood on
// 「足元と、確認済みの帰路への合流点を照合しています」 for 14 s until it died.
test('with no recorded crumb near, the walk back takes the received safe cells toward the gate', async () => {
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const rack = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const feet = { x: 1940.5, y: 74.62, z: 1454.5 }
  const walked = []
  const c = { shared: {}, getFeet: () => feet, where: () => feet, getBlock: (x, y, z) => y <= 72 ? rack : air, cancelled: () => false,
    hands: { walk: async p => { walked.push(p); return true } },
    runtime: { raw: () => ({ health: 6, dimension: 'nether' }), host: () => ({ world: { revision: () => 7 } }) } }
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, route: [] }
  const out = await returnAlongRoute(c, nether)
  assert.match(out.reason, /ゲートへ戻ります/)
  assert.equal(walked.length, 1)
  assert.ok(Math.hypot(walked[0].x - 1932.5, walked[0].z - 1456.5) < 4, JSON.stringify(walked[0]))
})

// Live 2026-12-10 06:22:39 and 08:05:18 JST by the warped forest: the received cell nearest the gate, (1934, 70, 1807),
// stood on one block over a fire; the Bot burned to death a block from it, and later stood on its rim.
test('a cell toward the gate that stands over fire or beside lava is not walked to', async () => {
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const rack = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
  const fire = { known: true, name: 'minecraft:fire', boundingBox: 'empty', extra: [] }
  const feet = { x: 1940.5, y: 73, z: 1500.5 }
  const walked = []
  // North of the Bot (toward the gate) every floor block lies over a fire.
  const getBlock = (x, y, z) => y === 71 && z < 1500 ? fire : y <= 72 ? rack : air
  const c = { shared: {}, getFeet: () => feet, where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }), getBlock, cancelled: () => false, log: () => {},
    hands: { walk: async p => { walked.push(p); return true }, why: () => '' },
    runtime: { raw: () => ({ health: 20, dimension: 'nether' }), host: () => ({ world: { revision: () => null } }) } }
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, route: [] }
  const out = await returnAlongRoute(c, nether)
  assert.equal(walked.filter(p => p.z < 1500).length, 0, JSON.stringify(walked))
  assert.match(out.reason, /掘る・積む・足場を置く道でゲートへ近づきます/)
})
