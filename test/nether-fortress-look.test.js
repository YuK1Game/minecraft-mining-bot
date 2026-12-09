'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { lookForBricks, lookAtTunnelEnd } = require('../src/modes/nether/fortress-look')
const { tunnelStep, TUNNEL_Y } = require('../src/modes/nether/fortress-tunnel')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const brick = { known: true, name: 'minecraft:nether_bricks', boundingBox: 'block', extra: [] }

test('bricks far under the feet are found, the nearest mass first; a lone brick is not a fortress', () => {
  const getBlock = (x, y, z) => x >= 10 && x <= 20 && z >= -3 && z <= 3 && y === 62 ? brick : x === -30 && y === 100 && z === 0 ? brick : rock
  const { brick: found, unknown } = lookForBricks(getBlock, { x: 0, y: 102, z: 0 })
  assert.deepEqual(found, { x: 10, y: 62, z: 0 })
  assert.equal(unknown, 0)
  assert.equal(lookForBricks(() => rock, { x: 0, y: 102, z: 0 }).brick, null)
})

test('the look names where the bricks lie from the tunnel\'s end and makes them the fortress; with none it says so', () => {
  const said = []
  const nether = {}
  const getBlock = (x, y, z) => x >= 10 && x <= 20 && z >= 4 && z <= 9 && y === 62 ? brick : rock
  assert.deepEqual(lookAtTunnelEnd({ getBlock, log: line => said.push(line) }, nether, { x: 0, y: 102, z: 0 }), { x: 10, y: 62, z: 4 })
  assert.deepEqual(nether.fortress, { x: 10, y: 62, z: 4 })
  assert.match(said[0], /要塞のレンガを見つけました（10, 62, 4・地下通路の終わり 0, 102, 0 から 東 10・南 4・下 40）/)
  const none = {}
  const half = (x, y, z) => x > 0 ? { known: false } : rock
  assert.equal(lookAtTunnelEnd({ getBlock: half, log: line => said.push(line) }, none, { x: 0, y: 102, z: 0 }), null)
  assert.equal(none.fortress, undefined)
  assert.match(said[1], /のまわり 40m に要塞のレンガは見当たりません（Y34〜112・受信していないマス 4\d%）/)
})

// The tunnel ends under the roof with the fortress in a cavern below it: the guess is not dropped unseen.
test('a tunnel that ends over the fortress looks down before the walk judges the guess', async () => {
  // Rock above Y100, a cavern under it, a brick bridge at Y62 through the cavern.
  const set = new Map()
  const getBlock = (x, y, z) => set.get(`${x},${y},${z}`) ?? (y > 100 ? rock : y === 62 && Math.abs(x) <= 2 ? brick : air)
  let feet = { x: 0, y: TUNNEL_Y, z: 0 }
  set.set(`0,${TUNNEL_Y},0`, air); set.set(`0,${TUNNEL_Y + 1},0`, air)
  const said = []
  const nether = { fortressGuess: { x: 0, y: 70, z: 30 } }
  const ctx = { getBlock, log: line => said.push(line), hands: { canMine: () => true, pick: async () => true, mine: async p => { set.set(`${p.x},${p.y},${p.z}`, air); return true } } }
  let out = {}
  for (let i = 0; i < 200 && out !== null; i++) out = await tunnelStep(ctx, nether, feet, nether.fortressGuess, { pending: reason => ({ reason }), walk: async p => { feet = { ...p }; return true }, recordStep: () => {} })
  assert.equal(out, null, said.join('\n'))
  assert.ok(nether.fortressTunnel.walled, 'no rock leads down')
  assert.ok(feet.y > 100)
  assert.ok(nether.fortress && nether.fortress.y === 62, JSON.stringify(nether.fortress))
  assert.ok(said.some(line => /要塞のレンガを見つけました/.test(line)), said.join('\n'))
})
