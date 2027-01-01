'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const registry = require('prismarine-registry')('bedrock_1.26.60')

// The nether arrival gate where a fireball lit a patch: the Bot's cell (1937, 72, 1454) and the open cell west of it
// burned, every start node was refused 「The starting footprint has no known safe support」 and health ran from 17 to 0
// (live 2026-12-10 09:56:27-34 JST). Blocks as read by the PC at 10:05 (x 1934-1940, z 1451-1457).
const LEGEND = { '.': 'air', F: 'fire', N: 'netherrack', B: 'blackstone', D: 'dirt', C: 'cobblestone' }
const ROWS = {
  75: ['NNNNN..', 'NNNN...', '.......', '.......', '.C.....', 'CC.....', 'CC.....'],
  74: ['NNNNNN.', 'NNNNN..', '.NNBBBB', '....D..', '.C.....', '.......', 'CC.....'],
  73: ['NNNNNNN', 'NNNNNNN', 'NNNBBBB', '....D.B', 'C.BBBBB', '..BBBBB', 'CBBBBBB'],
  72: ['NNNNNNN', 'NNNNNNN', 'N..BBBB', '.....BB', '..BBBBB', 'NBBBBBB', 'BBBBBBB'],
  71: ['NNNNNNN', 'NNNNNNN', 'NNNNNNN', '..BBBBB', 'N.BBBBB', 'NBBBBBB', 'BBBBBBB'],
  70: ['NNNNNNN', 'NNNNNNN', 'NNNNNNN', 'NNNNNNN', 'NNNNNNN', 'NBNNNNN', 'BNNNNNN']
}
const fireStates = Object.fromEntries(Object.entries(registry.blockStates[registry.blocksByName.fire.minStateId].states).map(([k, v]) => [k, v.value]))

function scene (fires, extra = {}) {
  const lit = new Set(fires)
  const getBlock = (x, y, z) => {
    const k = `${x},${y},${z}`
    const name = extra[k] ?? (lit.has(k) ? 'fire' : (ROWS[y]?.[z - 1451]?.[x - 1934] ? LEGEND[ROWS[y][z - 1451][x - 1934]] : (y <= 70 ? 'netherrack' : 'air')))
    return { known: true, name: `minecraft:${name}`, boundingBox: name === 'air' || name === 'fire' ? 'empty' : 'block', properties: name === 'fire' ? fireStates : {}, extra: [] }
  }
  const nav = createNavigator({ world: { getBlock, revision: () => 1 } })
  let state = nav.physics.fromServer({ position: { x: 1937.3, y: 72 + 1.62, z: 1454.7 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  for (let i = 0; i < 5; i++) state = nav.physics.step(state, {})
  return { nav, state }
}
const plan = (f, x, y, z) => f.nav.plan(f.state, { x, y, z }, { maxDistance: 8, maxExpanded: 2000 })

test('a body in a burning patch walks out through the fire beside it', () => {
  const f = scene(['1937,72,1454', '1936,72,1454'])
  const out = plan(f, 1935.5, 71, 1454.5)
  assert.equal(out.ready, true, out.reason)
  assert.equal(plan(f, 1933.5, 71, 1454.5).ready, true)
})

test('a route never ends in the fire, and fire away from the body stays closed', () => {
  const f = scene(['1937,72,1454', '1936,72,1454'])
  assert.equal(plan(f, 1936.5, 72, 1454.5).ready, false)
  // A fire not touching the body's fire is a hazard as before: the only way west is through (1935, 71, 1454).
  const g = scene(['1937,72,1454', '1935,71,1454'], { '1934,71,1454': 'netherrack', '1934,72,1454': 'netherrack', '1934,73,1454': 'netherrack' })
  assert.equal(plan(g, 1935.5, 71, 1454.5).ready, false)
})

test('lava beside a burning body stays closed', () => {
  const f = scene(['1937,72,1454'], { '1936,72,1454': 'lava' })
  const out = plan(f, 1935.5, 71, 1454.5)
  assert.equal(out.ready, false)
})

test('without fire at the body nothing changes: a burning cell on the way is refused', () => {
  const f = scene(['1936,72,1454'])
  f.state = f.nav.physics.fromServer({ position: { x: 1937.5, y: 73.62, z: 1454.5 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  for (let i = 0; i < 5; i++) f.state = f.nav.physics.step(f.state, {})
  assert.equal(plan(f, 1935.5, 71, 1454.5).ready, false)
})

// Live 2027-01-01 16:00-16:08 JST: a corner of the body 0.11 inside a sweet berry bush on a hillside. Blocks as received
// (x -17..-11, z -38..-32).
function berries (feet, extra = {}) {
  const rows = {
    119: ['.......', '.......', '...S...', '.......', '..L....', 'G......', 'GG.....'],
    118: ['GGG...L', 'GGG...L', 'GGGG..L', 'GG.G.S.', 'GGGC...', 'GGGG...', 'GGGG...']
  }
  const names = { '.': 'air', S: 'sweet_berry_bush', G: 'grass_block', L: 'spruce_log', C: 'cobblestone' }
  const getBlock = (x, y, z) => {
    const name = extra[`${x},${y},${z}`] ?? (y <= 117 ? 'grass_block' : names[rows[y]?.[z + 38]?.[x + 17] ?? '.'])
    return { known: true, name: `minecraft:${name}`, boundingBox: ['air', 'sweet_berry_bush', 'lava'].includes(name) ? 'empty' : 'block', properties: name === 'sweet_berry_bush' ? { growth: 3 } : {}, extra: [] }
  }
  const nav = createNavigator({ world: { getBlock, revision: () => 1 } })
  let state = nav.physics.fromServer({ position: { ...feet, y: feet.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  for (let i = 0; i < 5; i++) state = nav.physics.step(state, {})
  return { nav, state }
}

test('a body whose corner is in a sweet berry bush walks out of it, and no walk goes into one', () => {
  const pricked = { x: -13.156813621520996, y: 119, z: -34.81140899658203 }
  const out = plan(berries(pricked), -14.5, 119, -32.5)
  assert.equal(out.ready, true, out.reason)
  assert.equal(plan(berries(pricked), -13.5, 119, -35.5).ready, false, 'the bush is no place to go')
  const clear = plan(berries({ x: -13.5, y: 119, z: -34.5 }), -13.5, 119, -35.5)
  assert.equal(clear.ready, false, 'nor from outside')
})
