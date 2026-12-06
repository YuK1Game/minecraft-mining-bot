'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { planBuildRoute } = require('../src/movement/build-route')
const { buildWalk } = require('../src/modes/player-build-walk')
const { transientFailure } = require('../src/modes/build-walk-memo')
const { climbOut } = require('../src/modes/player-climb')

const solid = (name = 'deepslate') => ({ known: true, name: `minecraft:${name}`, boundingBox: 'block', extra: [] })
const air = () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] })
const lava = () => ({ known: true, name: 'minecraft:lava', boundingBox: 'empty', properties: { liquid_depth: 0 }, extra: [] })

test('build-route escapes a lava-adjacent start without stepping onto lava, and never re-enters lava-adjacent cells from safety', () => {
  // Lava wall along x=-1 at y=-46..-45. Solid floor everywhere else at y<=-46, air above.
  const getBlock = (x, y, z) => {
    if (x === -1 && (y === -46 || y === -45)) return lava()
    return y <= -46 ? solid() : air()
  }
  // Starting at (0, -45, 0) beside lava: must find a route out to (3, -45, 0) without ever touching x=-1.
  const escape = planBuildRoute({ getBlock, start: { x: 0, y: -45, z: 0 }, target: { x: 3, y: -45, z: 0 }, done: c => c.x === 3 && c.y === -45 && c.z === 0, blocks: 0, pad: 4 })
  assert.equal(escape.ok, true, escape.code)
  assert.ok(escape.steps.every(s => s.to.x >= 0), 'never steps into lava column')
  assert.deepEqual(escape.steps.at(-1).to, { x: 3, y: -45, z: 0 })

  // Starting from safe ground (2, -45, 0): must never enter lava-adjacent cell (0, -45, 0).
  const blocked = planBuildRoute({ getBlock, start: { x: 2, y: -45, z: 0 }, target: { x: 0, y: -45, z: 0 }, done: c => c.x === 0 && c.y === -45 && c.z === 0, blocks: 0, pad: 4 })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'NO_BUILD_ROUTE')
})

test('buildWalk carries out a lava-adjacent escape route step by step without barring the escape', async () => {
  // Narrow ledge at (0, -45, 0) beside lava at x=-1, and (1, -45, 0) is also lava-diagonal to (-1, -45, 1) -> needs 2 steps to reach safe (2, -45, 0).
  const getBlock = (x, y, z) => {
    if (x === -1 && (y === -46 || y === -45)) return lava()
    if (x === 0 && z === 1 && y === -45) return lava()
    return y <= -46 ? solid() : air()
  }
  const at = { x: 0.5, y: -45, z: 0.5 }
  const walked = []
  const ports = {
    feet: () => ({ ...at }),
    block: getBlock,
    walk: async target => { walked.push({ ...target }); at.x = target.x; at.y = target.y; at.z = target.z; return true },
    canMine: () => false,
    mine: async () => false,
    fill: () => 0
  }
  const out = await buildWalk({ ports, target: { x: 3, y: -45, z: 0 }, done: c => c.x === 3 && c.y === -45 && c.z === 0, sleep: async () => {}, limits: { pad: 4 } })
  assert.equal(out.ok, true, out.code)
  assert.equal(Math.floor(at.x), 3)
  assert.ok(walked.every(p => Math.floor(p.x) >= 0))
})

test('pose-normalization walk refusals are transient and do not bar edges in build-walk-memo', () => {
  assert.equal(transientFailure('Wait for a supported landing before planning'), true)
  assert.equal(transientFailure('The starting footprint has no known safe support'), true)
  assert.equal(transientFailure('The current footprint has no known safe support'), true)
  assert.equal(transientFailure('Low block step-down lacks bounded known support'), true)
})

test('climbOut lands and steps off a rim onto a supported column before choosing its pillar column', async () => {
  // Airborne over an empty column (0, -46, 0), landing onto the rim and footing onto (0, -45, 1).
  const at = { x: 0.33, y: -44.83, z: 0.77 }
  const cells = new Map([
    ['0,-46,0', air()],
    ['0,-46,1', solid()],
    ['0,-45,1', air()],
    ['0,-44,1', air()],
    ['0,-43,1', solid()],
    ['0,-42,1', air()]
  ])
  const block = (x, y, z) => {
    const k = `${x},${y},${z}`
    if (cells.has(k)) return cells.get(k)
    if (y >= -42) return air()
    return solid()
  }
  let landed = 0, footed = 0, dirt = 4
  const pillared = []
  const ports = {
    feet: () => ({ ...at }),
    block,
    dirt: () => dirt,
    land: async () => { landed++; at.y = -45; return true },
    footing: async () => { footed++; at.x = 0.5; at.y = -45; at.z = 1.5; return true },
    walk: async target => { at.x = target.x; at.y = target.y; at.z = target.z; return true },
    canMine: () => true,
    mine: async cell => { cells.set(`${cell.x},${cell.y},${cell.z}`, air()); return true },
    pillar: async (col, y) => { pillared.push({ col, y }); cells.set(`${col.x},${y},${col.z}`, solid('dirt')); at.y = y + 1; dirt--; return { ok: true } }
  }
  const out = await climbOut({ ports, sleep: async () => {} })
  assert.equal(landed, 1)
  assert.equal(footed, 1)
  assert.equal(out.ok, true, out.reason)
  assert.ok(pillared.length > 0 && pillared.every(p => p.col.x === 0 && p.col.z === 1))
})
