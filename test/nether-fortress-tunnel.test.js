'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { tunnelStep, checkStep, TUNNEL_Y } = require('../src/modes/nether/fortress-tunnel')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const lava = { known: true, name: 'minecraft:lava', boundingBox: 'empty', extra: [] }
const brick = { known: true, name: 'minecraft:nether_bricks', boundingBox: 'block', extra: [] }

function world (special = {}) {
  const set = new Map(Object.entries(special))
  return { set, getBlock: (x, y, z) => set.get(`${x},${y},${z}`) ?? rock }
}


test('a step that would open a cell beside lava is refused; the tunnel moves sideways', () => {
  const w = world({ '11,40,0': lava })
  // Level step east to (10,40,0): cell (10,40,0) has lava at (11,40,0) beside it.
  assert.equal(checkStep(w.getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'lava')
  assert.equal(checkStep(w.getBlock, { x: 9, y: 40, z: 0 }, { x: 9, y: 40, z: 1 }).ok, true)
  // Unknown terrain is never opened.
  const unknown = { getBlock: (x, y, z) => x === 10 && y === 41 ? { known: false } : rock }
  assert.equal(checkStep(unknown.getBlock, { x: 9, y: 40, z: 0 }, { x: 10, y: 40, z: 0 }).why, 'unknown')
})

test('the tunnel goes down a stair to the tunnel level, along without touching lava, then up into the fortress', async () => {
  const special = {}
  // A lava pocket on the straight line at the tunnel level.
  for (let z = -1; z <= 1; z++) special[`30,${TUNNEL_Y},${z}`] = lava
  // Fortress bricks above the goal.
  // The fortress: a brick floor at Y70 with an open corridor over it, round the predicted centre.
  for (let x = 80; x <= 120; x++) for (let z = -6; z <= 6; z++) { special[`${x},70,${z}`] = brick; for (let y = 71; y <= 74; y++) special[`${x},${y},${z}`] = air }
  const w = world(special)
  let feet = { x: 0, y: 60, z: 0 }
  w.set.set('0,60,0', air); w.set.set('0,61,0', air)
  const nether = {}, mined = []
  const ctx = { getBlock: w.getBlock, log () {}, hands: { canMine: () => true, pick: async () => true, mine: async p => { mined.push(p); w.set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  const path = [feet]
  let ended = false
  for (let i = 0; i < 400 && !ended; i++) {
    const out = await tunnelStep(ctx, nether, feet, { x: 100, z: 0 }, { pending: reason => ({ done: false, reason }), walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
    if (out === null) ended = true
    else path.push(feet)
  }
  assert.equal(ended, true, JSON.stringify(feet))
  assert.equal(nether.fortressTunnel.done, true)
  assert.ok(path.some(p => p.y === TUNNEL_Y), 'reached the tunnel level')
  assert.ok(Math.abs(feet.x - 100) <= 40 && feet.y === 71, JSON.stringify(feet))
  assert.equal(w.getBlock(feet.x, 70, feet.z).name, 'minecraft:nether_bricks', 'stands on the fortress floor')
  // No opened cell touches lava.
  const lavaAt = new Set(Object.keys(special).filter(k => special[k] === lava))
  for (const p of mined) {
    for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      assert.ok(!lavaAt.has(`${p.x + dx},${p.y + dy},${p.z + dz}`), `opened ${p.x},${p.y},${p.z} next to lava`)
    }
  }
  // Every step moves one block.
  for (let i = 1; i < path.length; i++) assert.ok(Math.abs(path[i].x - path[i - 1].x) + Math.abs(path[i].z - path[i - 1].z) <= 1)
})
