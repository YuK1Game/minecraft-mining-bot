'use strict'
// Hurt in the Nether near the gate, the walk back asks the fight to give way (dragon-nether-route.js
// `returnAlongRoute` → combat-coordinator.js `yieldToGate`). Live 2026-12-07 18:34:57-18:35:42 JST: by the gate's
// magma cubes 「記録済みの退路をゲートまで戻ります」 waited for each fight and the Bot died 20 m from the portal.
const test = require('node:test')
const assert = require('node:assert/strict')
const { returnAlongRoute } = require('../src/modes/dragon-nether-route')

function ctx (health, feet) {
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  return { shared: {}, getFeet: () => feet, where: () => feet, getBlock: () => air, hands: { walk: async () => false }, cancelled: () => false,
    runtime: { raw: () => ({ health, dimension: 'nether' }), host: () => ({ world: { revision: () => 1 } }) } }
}

test('hurt on the way back, the fight gives way for a few seconds, near the gate or far; healthy, it does not', async () => {
  const nether = { gate: { x: 1966, y: 75, z: 1440 }, route: [] }
  const hurt = ctx(10.2, { x: 1967.5, y: 75, z: 1455.5 })
  await returnAlongRoute(hurt, nether).catch(() => null)
  assert.ok(hurt.shared.gateRetreat?.until > Date.now())
  const well = ctx(18, { x: 1967.5, y: 75, z: 1455.5 })
  await returnAlongRoute(well, nether).catch(() => null)
  assert.equal(well.shared.gateRetreat, undefined)
  const far = ctx(8, { x: 2013.5, y: 90, z: 1495.5 })
  await returnAlongRoute(far, nether).catch(() => null)
  assert.ok(far.shared.gateRetreat?.until > Date.now(), '100 m out too (19:02 JST)')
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
