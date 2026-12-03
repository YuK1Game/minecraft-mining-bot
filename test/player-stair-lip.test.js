'use strict'

// On the lip of a half-high step no walk and no dig-and-stack route starts (src/modes/ledge-footing.js `onHalfLip`).
// Real Realm 2026-12-02 04:56-05:17 JST: the Bot stood on the lip of the outer wall's stairs (15325, 79, 11507..11508),
// predicted feet (15326.12666111738, 79.5, 11507.922923800856), over the floor's upper slabs whose tops are at y 79.
// For 21 minutes: 「掘る・積む道の途中で進めなくなりました（0 歩目のあと・The starting footprint has no known safe
// support）」, 「掘る・積む道もありません（NO_BUILD_ROUTE・調べたマス 2）」, and the build stood.
// The blocks are the ones received there (GET /blocks 05:14 JST): stairs facing with `weirdo_direction` 1 at x 15325,
// upper cobblestone slabs at y 78, air above.
// Real here: the navigation's planner and physics (movement/navigation.js `partialDrop` for half a block).
const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const { onHalfLip, onRim, adrift, footings } = require('../src/modes/ledge-footing')

const block = (name, properties = {}) => ({ known: true, name: `minecraft:${name}`, boundingBox: name === 'air' ? 'empty' : 'block', properties, extra: [] })
const STAIRS = block('stone_stairs', { 'minecraft:corner': 'none', upside_down_bit: 0, weirdo_direction: 1 })
const SLAB = block('cobblestone_slab', { 'minecraft:vertical_half': 'top' })
function received (x, y, z) {
  if (x < 15322 || x > 15330 || z < 11504 || z > 11512) return { known: false }
  if (y === 78) return SLAB
  if (y === 79 && x === 15325 && (z === 11507 || z === 11508)) return STAIRS
  if (y < 78) return block('stone')
  return block('air')
}
const LIP = { x: 15326.12666111738, y: 79.5, z: 11507.922923800856 }

test('the lip of a stair is a rim, and its stands are half a block down', () => {
  assert.equal(onRim(received, LIP), false, 'not a whole block\'s rim')
  assert.equal(onHalfLip(received, LIP), true)
  assert.equal(adrift(received, LIP), true)
  const stands = footings(received, LIP)
  assert.ok(stands.length >= 2, JSON.stringify(stands))
  assert.deepEqual(stands[0], { target: { x: 15326.5, y: 79, z: 11507.5 }, options: { partialDrop: true, maxDistance: 2, maxTicks: 40 } })
  assert.ok(stands.every(stand => stand.target.y === 79 && stand.target.x !== 15325.5), 'never onto the stairs themselves')
  // Standing on the step itself is no lip.
  assert.equal(onHalfLip(received, { x: 15325.5, y: 79.5, z: 11507.5 }), false)
  assert.equal(onHalfLip(received, { x: 15326.5, y: 79, z: 11507.5 }), false)
})

test('the navigation refuses a walk from the lip and plans the half drop onto the floor beside it', () => {
  const navigator = createNavigator({ world: { getBlock: received, revision: () => 1 } })
  const state = navigator.physics.fromServer({ position: { x: LIP.x, y: LIP.y + 1.62, z: LIP.z }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: true })
  const walk = navigator.plan(state, { x: 15327.5, y: 79, z: 11507.5 }, { maxDistance: 2 })
  assert.equal(walk.ready, false)
  assert.match(walk.reason, /starting footprint has no known safe support/)
  const drop = navigator.plan(state, { x: 15326.5, y: 79, z: 11507.5 }, { partialDrop: true, maxDistance: 2, maxTicks: 40 })
  assert.equal(drop.ready, true, drop.reason)
  const landed = drop.predictedTrace.at(-1)
  assert.ok(Math.abs(landed.y - 79) <= 0.05 && Math.hypot(landed.x - 15326.5, landed.z - 11507.5) <= 0.35, JSON.stringify(landed))
  // A whole block's drop from a stair's lip is still refused: the skin is for the half step only.
  const deep = (x, y, z) => y === 78 && x >= 15326 ? block('air') : received(x, y, z)
  const far = createNavigator({ world: { getBlock: deep, revision: () => 1 } })
  const high = far.physics.fromServer({ position: { x: LIP.x, y: LIP.y + 1.62, z: LIP.z }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: true })
  assert.equal(far.plan(high, { x: 15326.5, y: 78, z: 11507.5 }, { partialDrop: true, maxDistance: 2, maxTicks: 40 }).ready, false)
})

// Live 2026-12-04 08:37-08:41 JST (.local/incidents/porch-flood-0830-0845.log, 20261204-083818-standstill-STANDSTILL.json):
// standing on top of the open rooftop oak firing-rail trapdoor at (15337,84,11521), feet (15337.5,85,11521.673):
// low() must classify minecraft:trapdoor as non-floor, onRim()/footings() must offer a 1-block partialDrop onto the
// rooftop upper slab at (15337.5,84,11520.5), and navigation partialDrop must plan the descent onto the deck.
test('standing on an open rooftop oak trapdoor is a rim and partialDrop steps down onto the rooftop deck', () => {
  const { low } = require('../src/modes/low-block')
  const OPEN_TRAPDOOR = block('trapdoor', { direction: 3, open_bit: 1, upside_down_bit: 0 })
  const COBBLE = block('cobblestone')
  assert.equal(low(OPEN_TRAPDOOR), true, 'Bedrock oak minecraft:trapdoor is classified as a low/non-floor block')
  function roofWorld (x, y, z) {
    if (x < 15335 || x > 15339 || z < 11519 || z > 11523) return { known: false }
    if (y === 83 && z <= 11521) return SLAB
    if (y === 83 && x === 15337 && z === 11522) return COBBLE
    if (y === 84 && x === 15336 && z === 11521) return COBBLE
    if (y === 84 && (x === 15337 || x === 15338) && z === 11521) return OPEN_TRAPDOOR
    if (y === 85 && x === 15336 && z === 11521) return COBBLE
    if (y < 83) return COBBLE
    return block('air')
  }
  const RAIL_FEET = { x: 15337.5, y: 85, z: 11521.673 }
  assert.equal(onRim(roofWorld, RAIL_FEET), true)
  assert.equal(adrift(roofWorld, RAIL_FEET), true)
  const stands = footings(roofWorld, RAIL_FEET)
  assert.ok(stands.length >= 1, JSON.stringify(stands))
  // Either deck cell beside the rail is a fine landing: the slab deck north (z 11520) or the cobblestone south (z 11522).
  assert.ok([11520.5, 11522.5].includes(stands[0].target.z), JSON.stringify(stands[0]))
  assert.deepEqual({ ...stands[0], target: { ...stands[0].target, z: 0 } }, { target: { x: 15337.5, y: 84, z: 0 }, options: { partialDrop: true, maxDistance: 2, maxTicks: 40 } })

  const navigator = createNavigator({ world: { getBlock: roofWorld, revision: () => 1 } })
  const state = navigator.physics.fromServer({ position: { x: RAIL_FEET.x, y: RAIL_FEET.y + 1.62, z: RAIL_FEET.z }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: true })
  const walk = navigator.plan(state, stands[0].target, { maxDistance: 4 })
  assert.equal(walk.ready, false)
  assert.match(walk.reason, /starting footprint has no known safe support/)
  const drop = navigator.plan(state, stands[0].target, stands[0].options)
  assert.equal(drop.ready, true, drop.reason)
  const landed = drop.predictedTrace.at(-1)
  assert.ok(Math.abs(landed.y - 84) <= 0.05 && Math.hypot(landed.x - stands[0].target.x, landed.z - stands[0].target.z) <= 0.35, JSON.stringify(landed))
})
