'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { planBuildRoute } = require('../src/movement/build-route')
const { buildWalk } = require('../src/modes/player-build-walk')
const { transientFailure } = require('../src/modes/build-walk-memo')
const { climbOut } = require('../src/modes/player-climb')
const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')
const { outTarget } = require('../src/modes/standstill-aside')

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
  assert.equal(transientFailure('Controlled descent lacks bounded known support'), true)
  assert.equal(transientFailure('Partial recenter lacks bounded known support'), true)
  assert.equal(transientFailure('15401,-45,11399: 通常の地面に静止していることを確認できません。'), true)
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

test('footing plugs air directly underfoot on a lava-adjacent rim and retries settle with zero horizontal velocity (live 2026-12-06 21:11 JST)', async () => {
  // Real incident geometry at (15401.328, -44.834, 11400.769): hanging 0.069m on the rim of (15401, -46, 11401),
  // air at (15401, -46, 11400) over deepslate at (15401, -47, 11400), open lava on the west at x=15400.
  const cells = new Map([
    ['15400,-46,11400', lava()],
    ['15400,-46,11401', lava()],
    ['15400,-45,11401', lava()],
    ['15401,-47,11400', solid('deepslate')],
    ['15401,-46,11400', air()],
    ['15401,-46,11401', solid('deepslate')],
    ['15401,-46,11399', solid('deepslate')],
    ['15401,-45,11399', solid('deepslate')],
    ['15401,-45,11400', air()],
    ['15401,-45,11401', air()],
    ['15401,-44,11400', air()],
    ['15401,-44,11401', air()]
  ])
  const getBlock = (x, y, z) => cells.get(`${x},${y},${z}`) ?? (y <= -47 ? solid('deepslate') : air())
  const at = { x: 15401.328, y: -44.834, z: 11400.769 }
  const settleCalls = []
  const placed = []
  const items = [{ slot: 0, name: 'minecraft:cobblestone', count: 40 }]
  const operations = {
    inventory: { equip: async () => ({ phase: 'completed' }) },
    movement: {
      settle: options => {
        settleCalls.push(options)
        // First settle without explicit velocity fails as if stale west velocity drifted toward lava.
        if (!options.velocity) throw new Error('Lava prediction is unsupported')
        at.y = -45
      },
      start: () => { throw new Error('should not step sideways into lava-adjacent rim before plugging underfoot') }
    },
    mining: {},
    interactions: {
      previewPlaceAgainst: options => {
        const sup = getBlock(options.clicked.x, options.clicked.y, options.clicked.z)
        return sup?.known === true && sup.boundingBox === 'block' ? { ready: true } : { ready: false, errors: ['no support'] }
      },
      placeAgainst: async options => {
        placed.push(options)
        cells.set(`${options.position.x},${options.position.y},${options.position.z}`, solid('cobblestone'))
      }
    }
  }
  const ports = createScaffoldPorts({
    operations,
    getBlock,
    getFeet: () => ({ ...at }),
    getInventory: () => ({ known: true, items }),
    getMotion: () => ({ phase: 'idle' }),
    pillarStep: async () => ({}),
    sleep: async () => {}
  })
  assert.equal(await ports.footing({ x: 15329, z: 11520 }), true)
  assert.equal(placed.length, 1)
  assert.deepEqual(placed[0].position, { x: 15401, y: -46, z: 11400 })
  assert.equal(getBlock(15401, -46, 11400).name, 'minecraft:cobblestone')
  assert.equal(at.y, -45)
  assert.ok(settleCalls.some(c => c.velocity && c.velocity.x === 0 && c.velocity.y === 0 && c.velocity.z === 0))
})

test('plugUnderfoot refuses to place a floor directly above lava', async () => {
  const getBlock = (x, y, z) => {
    if (x === 0 && y === -47 && z === 0) return lava()
    if (x === 0 && y === -46 && z === 0) return air()
    if (x === 0 && y === -46 && z === 1) return solid('deepslate')
    return y <= -47 ? solid('deepslate') : air()
  }
  let called = 0
  const operations = {
    inventory: { equip: async () => ({ phase: 'completed' }) },
    movement: {},
    mining: {},
    interactions: {
      previewPlaceAgainst: () => { called++; return { ready: true } },
      placeAgainst: async () => { called++ }
    }
  }
  const ports = createScaffoldPorts({
    operations,
    getBlock,
    getFeet: () => ({ x: 0.328, y: -44.834, z: 0.769 }),
    getInventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cobblestone', count: 10 }] }),
    getMotion: () => ({ phase: 'idle' }),
    pillarStep: async () => ({}),
    sleep: async () => {}
  })
  assert.equal(await ports.plugUnderfoot(), false)
  assert.equal(called, 0)
})

test('standstill outTarget falls back to a lava-free cave footing when underground with no open sky', () => {
  // Underground cave ceiling at y=-41 (no 8-block open sky), lava along x=0, safe cave pocket at x=3..4.
  const getBlock = (x, y, z) => {
    if (x === 0 && (y === -46 || y === -45)) return lava()
    if (y <= -46 || y >= -41) return solid('deepslate')
    return air()
  }
  const target = outTarget({ cells: new Map(), feet: { x: 1.328, y: -44.834, z: 0.769 }, getBlock })
  assert.ok(target, 'finds a lava-free underground footing instead of refusing to move')
  assert.ok(target.x >= 2, `target should stay clear of lava at x=0, got x=${target.x}`)
})
